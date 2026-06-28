import type Database from "better-sqlite3";
import type { AccountRow } from "@/lib/db/types";
import { stableId } from "@/lib/sync/stable-id";

/**
 * Shared helpers for the zero-state relay routes (relay-spike / relay-action /
 * relay-thread / relay-send / relay-forward / relay-compose).
 *
 * Every relay route runs the REAL engine against a throwaway :memory: DB that it
 * hydrates from client-supplied state, then re-keys the resulting rows to stable
 * ids before shipping them back. These helpers were copy-pasted verbatim across
 * those routes; this module is the single source of truth so a schema/column
 * change only has to be made once.
 */

export type Row = Record<string, unknown>;

/**
 * The engine inserts contacts/threads/messages that FK-reference accounts(id),
 * so the account row must exist in the in-RAM DB. (Creds still come from the
 * `account` object via getImapAuth, not from this row.)
 */
export function hydrateAccountRow(mem: Database.Database, a: AccountRow): void {
  mem
    .prepare(
      `INSERT INTO accounts
         (id, email, display_name, imap_host, imap_port, app_password_enc,
          auth_type, status, created_at, last_sync_at, prefs_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.id, a.email, a.display_name, a.imap_host, a.imap_port, a.app_password_enc,
      a.auth_type, a.status, a.created_at, a.last_sync_at, a.prefs_json,
    );
}

/**
 * Generic INSERT OR IGNORE from a row's own keys; account_id forced to the
 * authenticated account, never trusted from the payload.
 * Column-aware: only writes columns that exist on the table (rows from
 * getContactLocal carry a joined custom_name that isn't a contacts column).
 */
export function insertRow(mem: Database.Database, table: string, row: Row, accountId: string): void {
  const valid = new Set(
    (mem.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
  const cols = Object.keys(row).filter((c) => c !== "account_id" && valid.has(c));
  if (valid.has("account_id")) cols.push("account_id");
  if (!cols.length) return;
  const placeholders = cols.map(() => "?").join(", ");
  const vals = cols.map((c) => (c === "account_id" ? accountId : bindable(row[c])));
  mem
    .prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`)
    .run(...vals);
}

/** Coerce an arbitrary JS value into something better-sqlite3 can bind. */
export function bindable(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return JSON.stringify(v);
}

/**
 * A message's stable natural key — Message-ID, or mailbox:UID when it has none.
 * Used to match server rows against the client's uploaded reconcile stubs.
 */
export function messageNaturalKey(m: Row): string {
  return (m.message_id as string) || `${m.mailbox}:${m.imap_uid}`;
}

/**
 * Re-key contacts/threads/messages from the engine's transient :memory: ids to
 * deterministic stable ids, so the client's store has stable identity across
 * syncs. Mutates the rows in place and rewrites the contact_id/thread_id FKs to
 * match. (account id is already stable — it's the real one.)
 */
export function rekeyRows(
  accountId: string,
  contacts: Row[],
  threads: Row[],
  messages: Row[],
): void {
  const contactMap = new Map<string, string>();
  for (const c of contacts) {
    const sid = stableId(accountId, "contact", c.email as string);
    contactMap.set(c.id as string, sid);
    c.id = sid;
  }
  const threadMap = new Map<string, string>();
  for (const t of threads) {
    const sid = stableId(accountId, "thread", t.thread_key as string);
    threadMap.set(t.id as string, sid);
    t.id = sid;
    if (t.contact_id) t.contact_id = contactMap.get(t.contact_id as string) ?? t.contact_id;
  }
  for (const m of messages) {
    m.id = stableId(accountId, "message", messageNaturalKey(m));
    if (m.contact_id) m.contact_id = contactMap.get(m.contact_id as string) ?? m.contact_id;
    if (m.thread_id) m.thread_id = threadMap.get(m.thread_id as string) ?? m.thread_id;
  }
}
