// SQLite singleton. Survives Next.js dev hot-reloads via globalThis so we never
// open the database file twice.
//
// The engine behind `openDatabase` is chosen at runtime — Node's built-in
// `node:sqlite` where it exists (the Android build), better-sqlite3 otherwise
// (dev and Docker, both still on Node 22). See [./sqlite-engine] for why. The
// `Database` import is now TYPES ONLY, so nothing here pulls in a native module.
import type Database from "better-sqlite3";
import { openDatabase } from "./sqlite-engine";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "../env";
import { DURABLE_SCHEMA_SQL, SCHEMA_SQL, MAIL_TABLES } from "./schema";
import { ADDITIVE_COLUMNS } from "./migrations";

function createDb(): Database.Database {
  const path = resolve(process.cwd(), env.databasePath);
  mkdirSync(dirname(path), { recursive: true });

  const db = openDatabase(path);
  db.pragma("journal_mode = WAL");
  // WAL + NORMAL is the durable-yet-fast combo: a committed write survives an app
  // crash, and a power cut at worst loses the last in-flight transaction without
  // corrupting the file. Good enough for a re-syncable cache on a no-UPS home server.
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  // ~10 concurrent users hit one SQLite file; wait up to 5s for the write lock
  // instead of throwing SQLITE_BUSY under brief contention.
  db.pragma("busy_timeout = 5000");
  // The server persists ONLY the durable tables (accounts + avatar_cache). The
  // mail tables are NEVER created here — they live in the browser's OPFS store and
  // the relay's :memory: DB. So even a stray write can't land mail on disk.
  db.exec(DURABLE_SCHEMA_SQL);
  // Self-heal an upgraded instance whose file predates the split (and therefore
  // still has the mail tables, possibly with data): drop them. Children-first so
  // FK references don't block the DROP. This is the structural privacy guarantee.
  dropMailTables(db);
  migrate(db);
  return db;
}

/** Strip every mail table off a DB (server disk only). Idempotent — DROP IF
 *  EXISTS — so a fresh durable-only DB is a no-op and an old full DB is purged. */
function dropMailTables(db: Database.Database): void {
  for (const t of MAIL_TABLES) db.exec(`DROP TABLE IF EXISTS "${t}"`);
}

/** True if a table physically exists in this DB. Lets the shared migrate() skip
 *  mail-table steps on the durable-only server disk DB. */
function hasTable(db: Database.Database, name: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`)
    .get(name);
}

/** Additive column migrations for databases created before a column existed.
 *  The column set lives in [./migrations] (ADDITIVE_COLUMNS) so the browser's
 *  OPFS DB can apply the exact same set and stay schema-compatible with rows the
 *  relay ships via SELECT *. */
function migrate(db: Database.Database): void {
  // `addColumn` reports whether it actually added the column, so the in_inbox
  // backfill below is tied to the column appearing (not just to user_version) —
  // a half-applied state can never leave queries reading a column that's missing.
  let addedInInbox = false;
  for (const { table, column, decl } of ADDITIVE_COLUMNS) {
    const added = addColumn(db, table, column, decl);
    if (table === "messages" && column === "in_inbox") addedInInbox = added;
  }
  // The remaining steps all touch mail tables, which don't exist on the server
  // disk DB (durable-only). Skip them there; they run in full on the :memory: and
  // browser DBs, which carry the mail tables.
  const hasMail = hasTable(db, "messages");
  // These indexes reference in_inbox, so they're created HERE (after the column
  // exists) rather than in schema.ts, which runs before this migration on an
  // existing DB. They serve the "is this conversation in the Inbox?" EXISTS checks.
  if (hasMail) {
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_messages_contact_inbox ON messages(contact_id, in_inbox);
       CREATE INDEX IF NOT EXISTS idx_messages_thread_inbox ON messages(thread_id, in_inbox);`,
    );
    // Backs getThreadByGmThrid's single-table THRID lookup. Created HERE (not in
    // schema.ts) because it references the gm_thrid column, which only exists after
    // the ADDITIVE_COLUMNS loop above — same reason as the in_inbox indexes.
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_threads_gm_thrid ON threads(account_id, gm_thrid);`,
    );
  }

  // One-time avatar-cache resets (bump the version as the resolver chain changes):
  //   v1 — drop consumer-webmail favicons wrongly stamped on people.
  //   v2 — re-resolve brand logos through the upgraded BIMI→Brandfetch→favicon
  //        chain and clear stale negatives. (Superset of v1, so it covers both.)
  if ((db.pragma("user_version", { simple: true }) as number) < 2) {
    db.exec(`DELETE FROM avatar_cache WHERE source IN ('favicon', 'bimi', 'none')`);
    db.pragma("user_version = 2");
  }

  // v3 — backfill in_inbox for rows synced before the column existed (they all
  // default to 1). Runs when the column was just added OR the version hasn't been
  // stamped yet, so a previously-interrupted migration still completes.
  if (hasMail && (addedInInbox || (db.pragma("user_version", { simple: true }) as number) < 3)) {
    backfillInInbox(db);
    db.pragma("user_version = 3");
  }

  // v4 — heal attachments wrongly flagged `inline` because they merely carried a
  // Content-ID (e.g. a forwarded inline image a client re-attached). They were
  // hidden from the attachment list AND the shared-media view while the body
  // never referenced them, so they vanished. Re-derive `inline` from a real cid
  // reference in the message HTML.
  if (hasMail && (db.pragma("user_version", { simple: true }) as number) < 4) {
    healInlineFlags(db);
    db.pragma("user_version = 4");
  }

  // v5 — privacy split: the server cache now holds ONLY public domain logos, keyed
  // by `@domain`. Purge every legacy address-keyed row (the old code stored even a
  // domain hit under the full contact address), so no contact's email address is
  // left sitting on the server disk. Personal photos live only in the browser
  // (OPFS) from now on. Runs on the durable/server DB (not gated by hasMail — the
  // table exists everywhere); harmless on the relay :memory:. NOT applied to the
  // OPFS DB, whose address-keyed rows are the legitimate personal cache (the worker
  // doesn't run these user_version steps).
  if ((db.pragma("user_version", { simple: true }) as number) < 5) {
    db.exec(`DELETE FROM avatar_cache WHERE email NOT LIKE '@%'`);
    db.pragma("user_version = 5");
  }
}

/** One-time: an attachment is only truly `inline` when the message body embeds
 *  its Content-ID (`<img src="cid:…">`). Flip the rest back to visible
 *  attachments, then refresh each message's `has_attachments` indicator. */
function healInlineFlags(db: Database.Database): void {
  const setVisible = db.prepare(`UPDATE attachments SET inline = 0 WHERE id = ?`);
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.content_id AS cid, m.body_html AS html
         FROM attachments a JOIN messages m ON m.id = a.message_id
        WHERE a.inline = 1`,
    )
    .all() as { id: string; cid: string | null; html: string | null }[];
  const tx = db.transaction((items: typeof rows) => {
    for (const r of items) {
      const referenced =
        !!r.cid && !!r.html && r.html.toLowerCase().includes("cid:" + r.cid.toLowerCase());
      if (!referenced) setVisible.run(r.id);
    }
  });
  tx(rows);
  // A message gains its 📎 indicator once it owns a now-visible attachment.
  db.prepare(
    `UPDATE messages SET has_attachments = 1
       WHERE has_attachments = 0
         AND EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = messages.id AND a.inline = 0)`,
  ).run();
}

/** One-time: derive `in_inbox` for already-synced messages. A message is in the
 *  Inbox when its Gmail labels include "\Inbox" (Gmail) or it lives in the INBOX
 *  mailbox (everyone else). Gmail labels are JSON, so we parse in JS to dodge
 *  LIKE/escaping pitfalls; the rest is a single set-based UPDATE. */
function backfillInInbox(db: Database.Database): void {
  // Our own outgoing messages keep a conversation active (it's only archived by an
  // explicit action), so they always stay in_inbox = 1 (the column default) and
  // are excluded below. Only received mail is judged by the server's Inbox state.
  const setOut = db.prepare(`UPDATE messages SET in_inbox = 0 WHERE id = ?`);
  const gmRows = db
    .prepare(
      `SELECT id, gm_labels FROM messages
        WHERE gm_labels IS NOT NULL AND direction = 'in'`,
    )
    .all() as { id: string; gm_labels: string }[];
  const tx = db.transaction((rows: { id: string; gm_labels: string }[]) => {
    for (const r of rows) {
      let inInbox = false;
      try {
        const labels = JSON.parse(r.gm_labels) as unknown;
        inInbox = Array.isArray(labels) && labels.includes("\\Inbox");
      } catch {
        inInbox = false;
      }
      if (!inInbox) setOut.run(r.id);
    }
  });
  tx(gmRows);
  // Non-Gmail rows carry no labels: a received message is in the Inbox iff it lives
  // in the INBOX mailbox.
  db.prepare(
    `UPDATE messages SET in_inbox = 0
       WHERE gm_labels IS NULL AND direction = 'in' AND upper(mailbox) <> 'INBOX'`,
  ).run();
}

/** Add a column if it's missing. Returns true iff it was actually added now.
 *  No-ops when the table doesn't exist at all (the mail tables are absent from the
 *  server disk DB), so the shared migration runs cleanly on the durable-only DB. */
function addColumn(
  db: Database.Database,
  table: string,
  column: string,
  decl: string,
): boolean {
  if (!hasTable(db, table)) return false;
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (cols.some((c) => c.name === column)) return false;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  } catch (e) {
    // The PRAGMA check above is not atomic across PROCESSES: whenever two of them
    // open the same file and migrate it at once, both can read "column missing" and
    // both issue the ALTER — the loser gets "duplicate column name" and, since this
    // runs at module load, takes the whole process down with it. That is exactly
    // what `next build` does: its page-data workers each import this module and
    // race on the freshly-created data/dumbemail.db, failing the production build
    // at random (seen on `prefs_json`). The column existing is the outcome we
    // wanted, so treat that one error as "someone else added it" and carry on;
    // anything else is a real migration failure and still throws.
    if (!/duplicate column name/i.test(e instanceof Error ? e.message : String(e))) throw e;
    return false;
  }
  return true;
}

const globalForDb = globalThis as unknown as { __dumbemailDb?: Database.Database };

// The on-disk cache singleton. Still the default for every request that doesn't
// opt into a scoped override — so existing behavior is byte-for-byte unchanged.
const diskDb: Database.Database = globalForDb.__dumbemailDb ?? createDb();

if (process.env.NODE_ENV !== "production") {
  globalForDb.__dumbemailDb = diskDb;
}

// ── Request-scoped DB override (zero-state relay) ─────────────────────────────
// When a request runs inside runWithDb(memDb, …), every query in queries.ts (and
// thus the whole sync engine) transparently targets memDb instead of the on-disk
// cache. That's the load-bearing trick of the "fat client + ephemeral relay"
// plan: sync.ts runs UNCHANGED against an in-RAM DB that's discarded when the
// request ends, so the server persists nothing of the user's mail to disk.
const dbScope = new AsyncLocalStorage<Database.Database>();

function currentDb(): Database.Database {
  return dbScope.getStore() ?? diskDb;
}

/** Route all DB access inside `fn` to `scoped` (e.g. a :memory: DB). */
export function runWithDb<T>(scoped: Database.Database, fn: () => T): T {
  return dbScope.run(scoped, fn);
}

/** A fresh in-memory DB with the full schema + migrations applied. The caller
 *  owns its lifecycle and MUST call `.close()` when the request ends to free it
 *  (and to keep the "nothing persisted" guarantee — :memory: dies with close). */
export function createMemoryDb(): Database.Database {
  const mem = openDatabase(":memory:");
  // FK OFF on purpose: the relay hydrates partial "reconcile stubs" (message rows
  // whose parent thread/contact aren't loaded) so the sync engine can detect flag
  // changes + expunges. The engine never relies on cascade during syncAccount, and
  // this DB is ephemeral, so enforcement buys nothing here. (The CLIENT's durable
  // OPFS DB keeps FK ON.)
  mem.pragma("foreign_keys = OFF");
  mem.exec(SCHEMA_SQL);
  migrate(mem);
  return mem;
}

// The binding imported as `{ db }` everywhere. A Proxy so each property access
// resolves against the *current* DB (scoped override or disk). Methods are bound
// to the real Database instance so better-sqlite3 keeps its `this`.
export const db: Database.Database = new Proxy({} as Database.Database, {
  get(_t, prop) {
    const real = currentDb() as unknown as Record<string | symbol, unknown>;
    const v = real[prop];
    return typeof v === "function"
      ? (v as (...a: unknown[]) => unknown).bind(real)
      : v;
  },
  set(_t, prop, value) {
    (currentDb() as unknown as Record<string | symbol, unknown>)[prop] = value;
    return true;
  },
});
