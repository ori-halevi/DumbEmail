// Additive column migrations, as plain data so BOTH sides can apply them:
//   • the server (better-sqlite3) — for existing on-disk DBs created before a
//     column existed (see db/index.ts migrate()), and
//   • the browser (sqlite-wasm/OPFS) — a fresh client DB applies SCHEMA_SQL then
//     these, so its schema matches the server's exactly (the relay ships rows via
//     SELECT *, which would fail to upsert against a missing column).
//
// Browser-safe: pure data, no imports. One source of truth for the column set.
//
// APPEND-ONLY. Both appliers (server migrate(), worker doInit()) skip a column that
// already exists, so adding entries is safe and idempotent. But NEVER remove or edit
// an entry: returning OPFS DBs already carry the old column (with its old type), and
// nothing ever drops it. Renaming a column or changing `decl` leaves old clients on
// the old shape, and the relay's `SELECT *` upsert then mismatches → broken sync. A
// real structural change needs a versioned, explicit migration (drop/rebuild), not an
// edit here.
export interface AdditiveColumn {
  table: string;
  column: string;
  decl: string;
}

export const ADDITIVE_COLUMNS: AdditiveColumn[] = [
  { table: "threads", column: "participants_json", decl: "TEXT" },
  { table: "threads", column: "is_group", decl: "INTEGER NOT NULL DEFAULT 0" },
  { table: "accounts", column: "auth_type", decl: "TEXT NOT NULL DEFAULT 'password'" },
  { table: "threads", column: "sender_type", decl: "TEXT" },
  { table: "contacts", column: "sender_type", decl: "TEXT" },
  { table: "messages", column: "bcc_json", decl: "TEXT" },
  { table: "messages", column: "send_state", decl: "TEXT" },
  { table: "messages", column: "list_unsubscribe", decl: "TEXT" },
  { table: "messages", column: "list_id", decl: "TEXT" },
  { table: "messages", column: "auth_results", decl: "TEXT" },
  { table: "messages", column: "gm_thrid", decl: "TEXT" },
  { table: "messages", column: "gm_labels", decl: "TEXT" },
  { table: "messages", column: "calendar_json", decl: "TEXT" },
  { table: "messages", column: "rsvp_status", decl: "TEXT" },
  { table: "messages", column: "receipt_requested", decl: "INTEGER NOT NULL DEFAULT 0" },
  { table: "messages", column: "read_receipt_at", decl: "INTEGER" },
  { table: "messages", column: "dn_to", decl: "TEXT" },
  { table: "messages", column: "bounce_reason", decl: "TEXT" },
  { table: "messages", column: "mdn_sent", decl: "INTEGER NOT NULL DEFAULT 0" },
  { table: "accounts", column: "prefs_json", decl: "TEXT" },
  { table: "contact_state", column: "custom_name", decl: "TEXT" },
  { table: "thread_state", column: "custom_name", decl: "TEXT" },
  { table: "thread_state", column: "silent_bcc", decl: "TEXT" },
  { table: "messages", column: "in_inbox", decl: "INTEGER NOT NULL DEFAULT 1" },
  // IMAP INTERNALDATE = real mailbox receive time; the ground truth for ordering.
  { table: "messages", column: "internal_date", decl: "INTEGER" },
  // Onboarding gate: when the user first pressed "start" on the empty Chats screen.
  // NULL for a fresh OR freshly-wiped mailbox (→ show the invite, don't auto-sync).
  { table: "accounts", column: "started_at", decl: "INTEGER" },
  // IMAP RFC822.SIZE captured at sync — lets openThread skip the per-open size FETCH.
  { table: "messages", column: "rfc822_size", decl: "INTEGER" },
  // Does the message carry a text/html part? (BODYSTRUCTURE at sync, then the parse
  // truth.) Lets a body stored WITHOUT its html re-fetch instead of staying stuck as
  // raw text forever. NULL = unknown — see the note in schema.ts.
  { table: "messages", column: "has_html_part", decl: "INTEGER" },
  // Gmail X-GM-THRID denormalized onto the thread — robust THRID re-file (a drifted
  // reply resolves by a single-table thread lookup, not a message-join that needs the
  // establishing message's stub hydrated). See upsertThread / getThreadByGmThrid.
  { table: "threads", column: "gm_thrid", decl: "TEXT" },
  // Where a draft was mirrored into the user's REAL IMAP Drafts mailbox (fidelity:
  // the draft exists in the actual account, visible in Gmail/Apple Mail). These
  // coordinates let us REPLACE the previous draft (delete-then-append, one per
  // thread) and remove it once the message is sent. NULL until first mirrored.
  { table: "drafts", column: "imap_uid", decl: "INTEGER" },
  { table: "drafts", column: "mailbox", decl: "TEXT" },
  // The message the composer's in-progress draft is replying to (In-Reply-To), so the
  // "reply" reference survives navigating away / reload. This is a LOCAL convenience
  // shortcut: it lives only in OPFS, NOT in the real mailbox. The fidelity-correct home
  // is the IMAP draft's own In-Reply-To header (see saveAsDraft/adoptShelfDraft) — but
  // mirroring every keystroke to the real Drafts folder would cost an IMAP round-trip
  // per edit and clutter the mailbox with half-typed text, so casual in-progress typing
  // keeps its reply target here until the user deliberately saves it as a real draft.
  { table: "drafts", column: "reply_to_message_id", decl: "TEXT" },
  // List-Unsubscribe-Post (RFC 8058) — the sender's opt-in to a silent one-click
  // POST unsubscribe, so "leave channel" needn't open their web form.
  { table: "messages", column: "list_unsubscribe_post", decl: "TEXT" },
  // When we last sent an unsubscribe request for this sender (local memory only).
  { table: "contact_state", column: "unsubscribed_at", decl: "INTEGER" },
];
