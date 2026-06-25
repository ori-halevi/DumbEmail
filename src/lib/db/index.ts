// better-sqlite3 singleton. Survives Next.js dev hot-reloads via globalThis so
// we never open the database file twice.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "../env";
import { SCHEMA_SQL } from "./schema";

function createDb(): Database.Database {
  const path = resolve(process.cwd(), env.databasePath);
  mkdirSync(dirname(path), { recursive: true });

  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  // WAL + NORMAL is the durable-yet-fast combo: a committed write survives an app
  // crash, and a power cut at worst loses the last in-flight transaction without
  // corrupting the file. Good enough for a re-syncable cache on a no-UPS home server.
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  // ~10 concurrent users hit one SQLite file; wait up to 5s for the write lock
  // instead of throwing SQLITE_BUSY under brief contention.
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA_SQL);
  migrate(db);
  return db;
}

/** Additive column migrations for databases created before a column existed. */
function migrate(db: Database.Database): void {
  addColumn(db, "threads", "participants_json", "TEXT");
  addColumn(db, "threads", "is_group", "INTEGER NOT NULL DEFAULT 0");
  // Phase 0 — architectural seams + sender classification.
  addColumn(db, "accounts", "auth_type", "TEXT NOT NULL DEFAULT 'password'");
  addColumn(db, "threads", "sender_type", "TEXT");
  addColumn(db, "contacts", "sender_type", "TEXT");
  addColumn(db, "messages", "bcc_json", "TEXT");
  addColumn(db, "messages", "send_state", "TEXT");
  addColumn(db, "messages", "list_unsubscribe", "TEXT");
  addColumn(db, "messages", "list_id", "TEXT");
  addColumn(db, "messages", "auth_results", "TEXT");
  addColumn(db, "messages", "gm_thrid", "TEXT");
  addColumn(db, "messages", "gm_labels", "TEXT");
  // P3 — iMIP calendar invites (RSVP cards).
  addColumn(db, "messages", "calendar_json", "TEXT");
  addColumn(db, "messages", "rsvp_status", "TEXT");
  // Per-account UI preferences (language, theme, …) as a JSON blob — synced
  // across the user's devices so the app looks the same everywhere.
  addColumn(db, "accounts", "prefs_json", "TEXT");
  // User-chosen display names (aliases) on the local decoration layer — shown in
  // place of the real header name / subject, which stays intact beside them.
  addColumn(db, "contact_state", "custom_name", "TEXT");
  addColumn(db, "thread_state", "custom_name", "TEXT");
  // Silent members: addresses auto-Bcc'd on every outgoing message in this
  // thread. Local-only (🟡 layer) — they never enter the visible roster
  // (recomputeThreadParticipants reads only to/cc), they only ride along as Bcc.
  addColumn(db, "thread_state", "silent_bcc", "TEXT");
  // Inbox-vs-Archived split: whether each message is currently in the Inbox.
  // `addColumn` reports whether it actually added the column, so the one-time
  // backfill below is tied to the column appearing (not just to user_version) —
  // a half-applied state can never leave queries reading a column that's missing.
  const addedInInbox = addColumn(db, "messages", "in_inbox", "INTEGER NOT NULL DEFAULT 1");
  // These indexes reference in_inbox, so they're created HERE (after the column
  // exists) rather than in schema.ts, which runs before this migration on an
  // existing DB. They serve the "is this conversation in the Inbox?" EXISTS checks.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_messages_contact_inbox ON messages(contact_id, in_inbox);
     CREATE INDEX IF NOT EXISTS idx_messages_thread_inbox ON messages(thread_id, in_inbox);`,
  );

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
  if (addedInInbox || (db.pragma("user_version", { simple: true }) as number) < 3) {
    backfillInInbox(db);
    db.pragma("user_version = 3");
  }

  // v4 — heal attachments wrongly flagged `inline` because they merely carried a
  // Content-ID (e.g. a forwarded inline image a client re-attached). They were
  // hidden from the attachment list AND the shared-media view while the body
  // never referenced them, so they vanished. Re-derive `inline` from a real cid
  // reference in the message HTML.
  if ((db.pragma("user_version", { simple: true }) as number) < 4) {
    healInlineFlags(db);
    db.pragma("user_version = 4");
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

/** Add a column if it's missing. Returns true iff it was actually added now. */
function addColumn(
  db: Database.Database,
  table: string,
  column: string,
  decl: string,
): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (cols.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  return true;
}

const globalForDb = globalThis as unknown as { __dumbemailDb?: Database.Database };

export const db: Database.Database = globalForDb.__dumbemailDb ?? createDb();

if (process.env.NODE_ENV !== "production") {
  globalForDb.__dumbemailDb = db;
}
