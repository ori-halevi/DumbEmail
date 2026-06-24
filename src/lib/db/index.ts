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

  // One-time avatar-cache resets (bump the version as the resolver chain changes):
  //   v1 — drop consumer-webmail favicons wrongly stamped on people.
  //   v2 — re-resolve brand logos through the upgraded BIMI→Brandfetch→favicon
  //        chain and clear stale negatives. (Superset of v1, so it covers both.)
  if ((db.pragma("user_version", { simple: true }) as number) < 2) {
    db.exec(`DELETE FROM avatar_cache WHERE source IN ('favicon', 'bimi', 'none')`);
    db.pragma("user_version = 2");
  }
}

function addColumn(
  db: Database.Database,
  table: string,
  column: string,
  decl: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

const globalForDb = globalThis as unknown as { __dumbemailDb?: Database.Database };

export const db: Database.Database = globalForDb.__dumbemailDb ?? createDb();

if (process.env.NODE_ENV !== "production") {
  globalForDb.__dumbemailDb = db;
}
