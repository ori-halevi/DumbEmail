// The browser-side persistent store. Runs SQLite (WASM) on an OPFS-backed file
// inside a Web Worker, so the fat client owns its own durable cache — the whole
// point of the zero-state re-architecture (server keeps nothing; this does).
//
// Uses the OPFS *SAHPool* VFS specifically: it persists to OPFS WITHOUT needing
// cross-origin isolation (COOP/COEP) headers, so the existing middleware/CSP
// stay untouched. The schema is imported from the SAME module the server uses
// ([@/lib/db/schema]) — one source of truth for both sides.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { SCHEMA_SQL, MAIL_TABLES } from "@/lib/db/schema";
import { ADDITIVE_COLUMNS } from "@/lib/db/migrations";

// A single step inside a `batch` transaction: either a raw statement or an
// in-place upsert of rows into a table (same semantics as the standalone `upsert`
// op, but run WITHOUT its own BEGIN/COMMIT so it composes into one transaction).
type BatchStep =
  | { sql: string; params?: unknown[] }
  | { upsert: string; rows: Record<string, unknown>[] };

interface WorkerReq {
  id: number;
  op: "init" | "exec" | "all" | "upsert" | "wipe" | "wipeAccount" | "batch";
  sql?: string;
  params?: unknown[];
  table?: string;
  rows?: Record<string, unknown>[];
  stmts?: BatchStep[];
}

// Every app table — for a clean wipe (spike reset / future "log out" purge).
const ALL_TABLES = [
  "messages",
  "attachments",
  "threads",
  "contacts",
  "sync_state",
  "deleted_messages",
  "contact_state",
  "thread_state",
  "drafts",
  "accounts",
  "avatar_cache",
];

// `self` typed loosely to dodge DOM-vs-WebWorker lib clashes in the shared tsconfig.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerReq>) => void) | null;
  postMessage: (msg: unknown) => void;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any = null;
let initPromise: Promise<void> | null = null;

// Single-flight: concurrent init messages share one open (two parallel
// installOpfsSAHPoolVfs calls would collide on the exclusive handle). On failure
// the promise is cleared so a later call can retry.
function init(): Promise<void> {
  if (db) return Promise.resolve();
  if (!initPromise) {
    initPromise = doInit().catch((e) => {
      initPromise = null;
      throw e;
    });
  }
  return initPromise;
}

async function doInit(): Promise<void> {
  // locateFile → the .wasm is served as a plain static asset from /public, so we
  // never depend on the bundler emitting/resolving the wasm. (The shipped type
  // omits the config arg, so call through a permissive cast.)
  const initModule = sqlite3InitModule as unknown as (
    cfg: { locateFile: (f: string) => string },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sqlite3: any = await initModule({ locateFile: () => "/sqlite3.wasm" });
  // The OPFS SAHPool handle is exclusive; a just-closed tab/worker may still be
  // releasing it. Retry briefly before giving up (a genuine second open tab).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pool: any;
  for (let attempt = 0; ; attempt++) {
    try {
      pool = await sqlite3.installOpfsSAHPoolVfs({ name: "dumbemail-opfs" });
      break;
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      // Distinguish two very different failures that both surface here, so the user
      // isn't told to "close the other tab" when the real problem is the browser:
      //   • UNSUPPORTED — the browser lacks the OPFS SAHPool APIs (no sync access
      //     handles / not a secure context / older Safari/Firefox). Retrying can't
      //     help, so fail fast with an actionable message instead of 6 pointless
      //     retries ending in a misleading "locked" error.
      //   • LOCKED — the exclusive handle is genuinely held (another tab, or one
      //     still releasing it on close). Retry briefly, then ask to close it.
      const unsupported = /missing required opfs|not (a )?secure|no opfs|opfs.*not (available|supported)/i.test(
        detail,
      );
      if (unsupported) {
        throw new Error(
          "הדפדפן הזה לא תומך באחסון המקומי (OPFS) שהמצב הזה דורש. נסו דפדפן מבוסס-Chrome עדכני (Chrome/Edge), ודאו שאתם ב-HTTPS ולא בגלישה פרטית. (" +
            detail +
            ")",
        );
      }
      if (attempt >= 6) {
        throw new Error(
          "OPFS is locked by another open tab of this app. Close the other tab and reload. (" +
            detail +
            ")",
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  db = new pool.OpfsSAHPoolDb("/dumbemail.sqlite3");
  // FK OFF — matches the relay's :memory: DB, which is also FK-off so it can
  // hydrate partial "reconcile stubs" (messages whose parent thread/contact
  // aren't loaded). With FK ON the client would reject those rows
  // (SQLITE_CONSTRAINT_FOREIGNKEY) when the relay legitimately streams them back.
  // Safe: upsert() uses ON CONFLICT DO UPDATE (never REPLACE, so no cascade-wipe),
  // and deletes are explicit/manual (deleteThread/Contact remove children first),
  // so we never relied on cascade anyway.
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(SCHEMA_SQL);
  // Apply the SAME additive columns the server applies, so the client schema
  // matches exactly (the relay ships rows via SELECT *). Idempotent: skip any
  // column that already exists (e.g. on a returning OPFS DB).
  for (const { table, column, decl } of ADDITIVE_COLUMNS) {
    const existing = db.exec({
      sql: `PRAGMA table_info(${table})`,
      rowMode: "object",
      returnValue: "resultRows",
    }) as { name: string }[];
    if (!existing.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
    }
  }
  // Mirror the server's in_inbox indexes (server creates these in db/index.ts after
  // the same migration). They back the "is this conversation in the Inbox?" EXISTS
  // checks in reads.ts; without them the client table-scans messages as the local
  // store grows. Created HERE (not in SCHEMA_SQL) because they reference in_inbox,
  // which only exists after the ADDITIVE_COLUMNS loop above.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_messages_contact_inbox ON messages(contact_id, in_inbox);
     CREATE INDEX IF NOT EXISTS idx_messages_thread_inbox ON messages(thread_id, in_inbox);`,
  );
  // Backs getThreadByGmThrid's single-table THRID lookup. Created HERE (not in
  // SCHEMA_SQL) because it references the gm_thrid column, which only exists after the
  // ADDITIVE_COLUMNS loop above — same reason as the in_inbox indexes.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_threads_gm_thrid ON threads(account_id, gm_thrid);`);
}

ctx.onmessage = async (e: MessageEvent<WorkerReq>) => {
  const { id, op, sql, params, table, rows, stmts } = e.data;
  try {
    if (op === "init") {
      await init();
      reply(id, { ok: true });
      return;
    }
    if (!db) throw new Error("client DB not initialized");
    if (op === "exec") {
      db.exec({ sql, bind: params ?? [] });
      reply(id, { ok: true });
      return;
    }
    if (op === "batch") {
      // All-or-nothing: a multi-step mutation (e.g. delete-thread: drop messages +
      // thread + state + tombstone, or a whole sync persist: rows + flags + cursors)
      // must not half-apply and leave the store inconsistent. Steps may be raw
      // statements OR upserts; both run inside the SAME transaction.
      db.exec("BEGIN");
      try {
        for (const s of stmts ?? []) {
          if ("upsert" in s) upsertWithin(s.upsert, s.rows);
          else db.exec({ sql: s.sql, bind: s.params ?? [] });
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      reply(id, { ok: true });
      return;
    }
    if (op === "upsert") {
      upsert(table!, rows ?? []);
      reply(id, { ok: true });
      return;
    }
    if (op === "wipe") {
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec("BEGIN");
      try {
        for (const t of ALL_TABLES) db.exec(`DELETE FROM ${t}`);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        // Restore the connection's persistent invariant (FK OFF — see doInit), NOT
        // ON: turning FK on here would make the next upsert of a reconcile stub
        // (a message whose parent thread/contact isn't loaded) fail with
        // SQLITE_CONSTRAINT_FOREIGNKEY, which is exactly what FK-off prevents.
        db.exec("PRAGMA foreign_keys = OFF");
      }
      reply(id, { ok: true });
      return;
    }
    if (op === "wipeAccount") {
      // Targeted purge of a SINGLE account's rows — used by a single-account logout
      // / "close account" when ANOTHER mailbox stays signed in, so logging out of one
      // doesn't nuke a co-signed-in account's cache (what a blunt `wipe` would do).
      // We resolve the account by email (the only identifier the logout/forget routes
      // hand back) and delete its mail tables FIRST — children before parents, and
      // before the accounts row, so the `account_id IN (SELECT id…)` subquery still
      // resolves. avatar_cache is shared/public (keyed by address, identical for every
      // user) so it is intentionally left untouched.
      const email = String((params ?? [])[0] ?? "").trim().toLowerCase();
      if (!email) throw new Error("wipeAccount requires an email");
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec("BEGIN");
      try {
        for (const t of MAIL_TABLES) {
          db.exec({
            sql: `DELETE FROM ${t} WHERE account_id IN (SELECT id FROM accounts WHERE email = ?)`,
            bind: [email],
          });
        }
        db.exec({ sql: `DELETE FROM accounts WHERE email = ?`, bind: [email] });
        // Also sweep ORPHANED mail rows — rows under an account_id no longer present in
        // `accounts`. A server-side id reissue for THIS same mailbox (delete + recreate)
        // leaves old-id rows that `WHERE email = ?` can't reach; this catches them, so
        // "erase every trace of me" is genuinely complete. Orphans belong to NO valid
        // signed-in account (every other account that stays in keeps its `accounts` row),
        // so this never touches a co-signed-in account's data. Mirrors sync.ts's own
        // orphan purge. (id is a NOT NULL PK, so the NOT IN never goes NULL-blind.)
        for (const t of MAIL_TABLES) {
          db.exec(`DELETE FROM ${t} WHERE account_id NOT IN (SELECT id FROM accounts)`);
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        db.exec("PRAGMA foreign_keys = OFF"); // restore the persistent invariant (see doInit)
      }
      reply(id, { ok: true });
      return;
    }
    if (op === "all") {
      const rows = db.exec({
        sql,
        bind: params ?? [],
        rowMode: "object",
        returnValue: "resultRows",
      });
      reply(id, { ok: true, rows });
      return;
    }
    throw new Error("unknown op: " + op);
  } catch (err) {
    reply(id, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};

// Primary-key columns per table — the conflict target for an in-place upsert.
// (Matches the schema's PRIMARY KEY / the natural key we update on.)
const PRIMARY_KEYS: Record<string, string[]> = {
  accounts: ["id"],
  contacts: ["id"],
  threads: ["id"],
  messages: ["id"],
  attachments: ["id"],
  sync_state: ["account_id", "mailbox"],
  contact_state: ["account_id", "contact_id"],
  thread_state: ["account_id", "thread_id"],
  deleted_messages: ["account_id", "message_id"],
  drafts: ["account_id", "thread_id"],
  avatar_cache: ["email"],
};

// Identifiers (table + column names) are interpolated into SQL, not bound. Values
// are always bound (safe), but a compromised/buggy relay response could carry a
// row whose KEY is `x); DROP TABLE messages; --`. Reject any identifier that isn't
// a plain SQL name before it reaches the query string. Defense-in-depth: the relay
// is semi-trusted and the threat model already assumes browser-side data, but an
// injected identifier must never execute.
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KNOWN_TABLES = new Set(ALL_TABLES);
function assertIdent(name: string, kind: string): void {
  if (!SAFE_IDENT.test(name)) throw new Error(`unsafe ${kind} identifier: ${name}`);
}
function assertSchema(table: string, cols: string[]): void {
  if (!KNOWN_TABLES.has(table)) throw new Error(`unknown table: ${table}`);
  for (const c of cols) assertIdent(c, "column");
}

function upsertSql(table: string, cols: string[]): string {
  const placeholders = cols.map(() => "?").join(", ");
  const pk = PRIMARY_KEYS[table];
  if (!pk) {
    // Unknown table — fall back to plain insert (no in-place merge).
    return `INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
  }
  const setCols = cols.filter((c) => !pk.includes(c));
  const conflict = setCols.length
    ? ` ON CONFLICT (${pk.join(", ")}) DO UPDATE SET ${setCols
        .map((c) => `${c} = excluded.${c}`)
        .join(", ")}`
    : ` ON CONFLICT (${pk.join(", ")}) DO NOTHING`;
  return `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})${conflict}`;
}

// Bulk upsert of server-supplied rows into `table`, one transaction. Uses
// ON CONFLICT(pk) DO UPDATE (in-place) — NOT INSERT OR REPLACE — so that with
// foreign_keys ON, refreshing a parent row never cascade-deletes its children.
//
// Rows are grouped by their exact column set so a HETEROGENEOUS batch is safe:
// deriving one column list from rows[0] would (a) drop columns that only later
// rows carry, and (b) — worse — bind missing columns as NULL and clobber stored
// values (e.g. a body-less stub mixed in would wipe a full row's body). Per-group
// SQL touches only the columns each row actually has.
function upsert(table: string, rows: Record<string, unknown>[]): void {
  if (rows.length === 0) return;
  db.exec("BEGIN");
  try {
    upsertWithin(table, rows);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// The grouping + statement execution of an upsert, WITHOUT transaction control, so
// it can run standalone (wrapped by upsert()) or composed into a larger `batch`
// transaction. Caller owns BEGIN/COMMIT.
function upsertWithin(table: string, rows: Record<string, unknown>[]): void {
  if (rows.length === 0) return;
  const groups = new Map<string, { cols: string[]; rows: Record<string, unknown>[] }>();
  for (const r of rows) {
    const cols = Object.keys(r);
    assertSchema(table, cols);
    const sig = cols.join("\x00");
    let g = groups.get(sig);
    if (!g) {
      g = { cols, rows: [] };
      groups.set(sig, g);
    }
    g.rows.push(r);
  }
  for (const { cols, rows: grp } of groups.values()) {
    const stmt = db.prepare(upsertSql(table, cols));
    try {
      for (const r of grp) {
        stmt.bind(cols.map((c) => bindable(r[c])));
        stmt.step();
        stmt.reset();
        stmt.clearBindings();
      }
    } finally {
      stmt.finalize();
    }
  }
}

function bindable(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  // Binary stays binary: sqlite-wasm binds a Uint8Array as a BLOB. JSON-stringifying
  // it (the fallback below) would silently corrupt attachment bytes into "[…]" text.
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  // Fallback for any unexpected nested shape — store as JSON text.
  return JSON.stringify(v);
}

function reply(id: number, payload: Record<string, unknown>): void {
  ctx.postMessage({ id, ...payload });
}
