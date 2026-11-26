// SQLite schema for DumbEmail. Applied idempotently on first open.
//
// The schema is split into TWO parts on purpose, because it serves three DBs with
// very different privacy roles:
//   • DURABLE_SCHEMA_SQL — the ONLY tables the server persists at rest
//     (`accounts` + the public `avatar_cache`). The server disk DB gets ONLY this.
//   • MAIL_SCHEMA_SQL — the real mailbox data (contacts/threads/messages/…). These
//     live ONLY in the browser's OPFS store and the relay's ephemeral `:memory:`
//     DB. They are NEVER created on the server disk, so even a stray write can't
//     land mail on the server — the zero-state guarantee is structural, not just
//     "we don't write to them".
// SCHEMA_SQL (the concatenation) is the FULL schema, used by the OPFS worker and
// `createMemoryDb()`. The server's `createDb()` uses DURABLE_SCHEMA_SQL alone.
// Everything is scoped by account_id (the logged-in mailbox) for isolation.

// ── Durable server-side tables (the only thing the server holds at rest) ──────
export const DURABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS accounts (
  id               TEXT PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE,
  display_name     TEXT,
  imap_host        TEXT NOT NULL,
  imap_port        INTEGER NOT NULL,
  app_password_enc TEXT NOT NULL,
  -- 'password' (App Password, the only mode today) | 'oauth2' (future seam).
  auth_type        TEXT NOT NULL DEFAULT 'password',
  status           TEXT NOT NULL DEFAULT 'active',
  created_at       INTEGER NOT NULL,
  last_sync_at     INTEGER,
  -- When the user first pressed "start" on the empty Chats screen (the onboarding
  -- gate). NULL = a fresh mailbox that hasn't been started yet OR one just reset by
  -- the "fresh start" wipe — in BOTH those states we show the inviting empty screen
  -- and DON'T auto-stream mail. Set once on the first explicit start; from then on
  -- the app auto-syncs normally. Reset to NULL by wipeAccountData so a wipe lands
  -- the user back on the exact same clean start screen as a brand-new account.
  started_at       INTEGER
);

-- Operator pre-approvals: emails the admin cleared to skip the approval gate
-- BEFORE the person has ever logged in (no account row exists yet, and we can't
-- create one — an account needs real IMAP credentials we don't have). At first
-- login the login route checks this allowlist; a match admits the new account as
-- 'active' instead of 'pending' and the entry is consumed. Durable + non-secret
-- (just an address the operator vouched for), so it lives on the server disk.
CREATE TABLE IF NOT EXISTS preapproved_emails (
  email      TEXT PRIMARY KEY,   -- lowercased
  created_at INTEGER NOT NULL
);

-- Resolved contact photos (the 🟡 local-enrichment layer). NOT account-scoped:
-- a photo depends only on the address/domain (BIMI logo, Gravatar, site favicon),
-- so it's identical for every user and shared across the whole instance. data is
-- NULL when source='none' (a cached negative, so we don't re-probe the network
-- on every render). fetched_at drives TTL re-resolution. Non-private (public
-- logos), so it's the one cache the server may keep.
CREATE TABLE IF NOT EXISTS avatar_cache (
  email        TEXT PRIMARY KEY,   -- lowercased address (Gravatar) or @domain key
  source       TEXT NOT NULL,      -- 'bimi' | 'gravatar' | 'favicon' | 'none'
  content_type TEXT,
  data         BLOB,
  fetched_at   INTEGER NOT NULL
);
`;

// ── Mail / local tables — browser OPFS + relay :memory: ONLY, never server disk ─
export const MAIL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS contacts (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email           TEXT NOT NULL,
  name            TEXT,
  avatar_color    TEXT,
  last_message_at INTEGER,
  last_snippet    TEXT,
  message_count   INTEGER NOT NULL DEFAULT 0,
  unread_count    INTEGER NOT NULL DEFAULT 0,
  -- Derived: 'person' | 'channel' | 'bot' — drives the Chats/Channels/Bots tabs.
  sender_type     TEXT,
  UNIQUE(account_id, email)
);
CREATE INDEX IF NOT EXISTS idx_contacts_account_last
  ON contacts(account_id, last_message_at DESC);

-- App-local state for a contact "chat" (the 🟡 layer): pin / mute / archive /
-- snooze. The main list is contacts, so this is where the user manages chats.
CREATE TABLE IF NOT EXISTS contact_state (
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id    TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  pinned        INTEGER NOT NULL DEFAULT 0,
  muted         INTEGER NOT NULL DEFAULT 0,
  archived      INTEGER NOT NULL DEFAULT 0,
  snoozed_until INTEGER,
  -- A user-chosen display name (alias) for this contact. Purely local — never
  -- sent over email, so the real header name (the ground truth) stays intact and
  -- is still shown alongside it. NULL = use the real/derived name.
  custom_name   TEXT,
  -- When we last sent a List-Unsubscribe request for this sender ("leave channel").
  -- Local memory only: the real world takes days to comply and never tells us it
  -- did, so this is used to say "request sent on X" — never "you're unsubscribed".
  unsubscribed_at INTEGER,
  PRIMARY KEY (account_id, contact_id)
);

-- A per-thread unsent draft (the composer's HTML), so a half-written reply
-- survives navigating away and reloads. Cleared on send.
CREATE TABLE IF NOT EXISTS drafts (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  html       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, thread_id)
);

CREATE TABLE IF NOT EXISTS threads (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id      TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  thread_key      TEXT NOT NULL,
  subject         TEXT,
  snippet         TEXT,
  last_message_at INTEGER,
  message_count   INTEGER NOT NULL DEFAULT 0,
  unread_count    INTEGER NOT NULL DEFAULT 0,
  -- Everyone on the conversation besides us (JSON [{name,address}]); is_group
  -- when 2+ such people make it a group chat rather than a 1:1. Backfilled
  -- lazily as threads are synced/opened (see recomputeThreadParticipants).
  participants_json TEXT,
  is_group        INTEGER NOT NULL DEFAULT 0,
  -- Derived classification of the conversation's other side:
  -- 'person' | 'channel' (newsletter / mailing list) | 'bot' (no-reply/transactional).
  sender_type     TEXT,
  -- Gmail X-GM-THRID denormalized onto the thread (the first message to carry one
  -- sets it; see upsertThread). Lets getThreadByGmThrid resolve a drifted reply by a
  -- single-table lookup, with no dependency on the establishing message's stub being
  -- in the relay's hydration window — the robust form of the THRID re-file.
  gm_thrid        TEXT,
  UNIQUE(account_id, thread_key)
);
CREATE INDEX IF NOT EXISTS idx_threads_contact_last
  ON threads(contact_id, last_message_at DESC);

-- User-set, app-local conversation state (the 🟡 "decoration" layer). Kept off
-- the threads row so the sync recompute never clobbers it. archived may later be
-- backed by an IMAP Archive move; the rest are local-only by nature.
CREATE TABLE IF NOT EXISTS thread_state (
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  pinned        INTEGER NOT NULL DEFAULT 0,
  muted         INTEGER NOT NULL DEFAULT 0,
  archived      INTEGER NOT NULL DEFAULT 0,
  snoozed_until INTEGER,
  -- A user-chosen name (alias) for this conversation/group. Local-only; the real
  -- email subject is never touched and is still shown alongside. NULL = use it.
  custom_name   TEXT,
  PRIMARY KEY (account_id, thread_id)
);
CREATE INDEX IF NOT EXISTS idx_thread_state_snoozed
  ON thread_state(account_id, snoozed_until);

CREATE TABLE IF NOT EXISTS messages (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_id        TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  contact_id       TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  mailbox          TEXT NOT NULL,
  imap_uid         INTEGER NOT NULL,
  message_id       TEXT,
  in_reply_to      TEXT,
  refs             TEXT,
  from_email       TEXT,
  from_name        TEXT,
  to_json          TEXT,
  cc_json          TEXT,
  subject          TEXT,
  date             INTEGER NOT NULL, -- the sender's Date: header (claimed send time) — DISPLAY ONLY
  -- The IMAP server's INTERNALDATE: when the message actually landed in the real
  -- mailbox (exactly what Gmail shows). This — not the sender-controlled Date:
  -- header — is the ground truth for ALL recency ordering, so a skewed/forged
  -- clock can't push a chat to the wrong place. NULL on rows synced before this
  -- column existed (callers fall back to the date column via COALESCE).
  internal_date    INTEGER,
  direction        TEXT NOT NULL,
  snippet          TEXT,
  body_text        TEXT,
  body_html        TEXT,
  has_body         INTEGER NOT NULL DEFAULT 0,
  seen             INTEGER NOT NULL DEFAULT 1,
  flagged          INTEGER NOT NULL DEFAULT 0,
  has_attachments  INTEGER NOT NULL DEFAULT 0,
  attachments_json TEXT,
  bcc_json         TEXT,            -- only known for messages we sent
  send_state       TEXT,           -- sending|sent|failed|bounced (NULL for received)
  list_unsubscribe TEXT,           -- raw List-Unsubscribe header (one-tap leave)
  -- List-Unsubscribe-Post (RFC 8058). Its only legal value is
  -- "List-Unsubscribe=One-Click", and its presence is the sender's promise that
  -- POSTing that body to the https target unsubscribes with NO confirmation page.
  -- Without it an https target is just a link we may open — never something we
  -- may POST to on the user's behalf.
  list_unsubscribe_post TEXT,
  list_id          TEXT,           -- List-Id: stable "room" id of a mailing list
  auth_results     TEXT,           -- Authentication-Results (DKIM/SPF/DMARC → ✓)
  gm_thrid         TEXT,           -- Gmail X-GM-THRID: authoritative thread id
  gm_labels        TEXT,           -- Gmail X-GM-LABELS (JSON): real, server-side labels
  calendar_json    TEXT,           -- parsed iMIP invite {method,event} (RSVP card)
  rsvp_status      TEXT,           -- our reply: ACCEPTED|DECLINED|TENTATIVE
  -- Read receipts (MDN / RFC 8098). On a message WE sent: receipt_requested=1 when
  -- we added a Disposition-Notification-To header, and read_receipt_at is the time
  -- the recipient's client confirmed they read it (the blue ✓✓). On a message we
  -- RECEIVED: dn_to is the address it asked us to notify, if any (Phase 2 reply).
  receipt_requested INTEGER NOT NULL DEFAULT 0,
  read_receipt_at  INTEGER,
  dn_to            TEXT,
  -- Why a sent message bounced (parsed from the DSN's Diagnostic-Code/Status), when
  -- send_state='bounced'. Short human text, e.g. "user unknown" / "mailbox full".
  bounce_reason    TEXT,
  -- Currently in the Inbox? (Gmail: has \Inbox label; others: in INBOX mailbox.)
  -- The Inbox-vs-Archived split derives from this: a conversation is "active"
  -- iff any of its messages is in_inbox.
  in_inbox         INTEGER NOT NULL DEFAULT 1,
  -- IMAP RFC822.SIZE: full raw message size in bytes, captured at envelope sync so
  -- openThread can enforce the render ceiling without a separate size FETCH on first
  -- open. NULL on rows synced before this column existed (→ size-fetch fallback).
  rfc822_size      INTEGER,
  -- Does this message's MIME structure carry a text/html part? Read from the
  -- BODYSTRUCTURE at envelope sync (free — we already fetch it), then overwritten
  -- with the ground truth of the actual parse when the body is downloaded. It exists
  -- so a body that landed WITHOUT its html (a partial/aborted fetch) is detectable and
  -- self-heals: has_body=1 alone can't tell "really a plain-text mail" apart from
  -- "a rich mail we stored broken", which left such a message stuck as a wall of raw
  -- text forever. NULL = unknown (rows synced before this column existed).
  has_html_part    INTEGER,
  UNIQUE(account_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_messages_thread_date
  ON messages(thread_id, date ASC);
CREATE INDEX IF NOT EXISTS idx_messages_contact_date
  ON messages(contact_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_messages_account_mailbox_uid
  ON messages(account_id, mailbox, imap_uid);
-- Speeds up LIKE-based search over subject/snippet/sender.
CREATE INDEX IF NOT EXISTS idx_messages_account_date
  ON messages(account_id, date DESC);
-- NOTE: the in_inbox indexes are created in migrate() (db/index.ts), AFTER the
-- column is added — not here, since this schema runs on an existing DB *before*
-- the migration, when the column may not exist yet.

-- Tombstones for messages the user "deleted for me" (the local layer). A deleted
-- message is physically dropped from the messages table, and its stable RFC
-- Message-ID is recorded here so a later re-sync that re-encounters the same
-- message on the server never re-imports and resurrects it. Keyed by Message-ID
-- (not UID), so the tombstone survives mailbox moves and UIDVALIDITY rollovers.
CREATE TABLE IF NOT EXISTS deleted_messages (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, message_id)
);

-- Attachment parts of a message, downloaded lazily when its body is fetched.
-- The blob lives here (not on the message row) so the messages table stays lean;
-- rows cascade-delete with their message.
CREATE TABLE IF NOT EXISTS attachments (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,
  filename     TEXT,
  content_type TEXT,
  size         INTEGER NOT NULL DEFAULT 0,
  inline       INTEGER NOT NULL DEFAULT 0,
  content_id   TEXT,
  data         BLOB,
  UNIQUE(message_id, idx)
);
CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);

CREATE TABLE IF NOT EXISTS sync_state (
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mailbox          TEXT NOT NULL,
  uid_validity     INTEGER,
  highest_uid      INTEGER NOT NULL DEFAULT 0,
  oldest_uid       INTEGER,
  fully_backfilled INTEGER NOT NULL DEFAULT 0,
  last_sync_at     INTEGER,
  PRIMARY KEY(account_id, mailbox)
);

-- The 🟡 local layer, merged: the authoritative record of every decision the
-- user has made ON TOP of their mail, from any of their devices.
--
-- Keyed by NATURAL keys ("contact:bob@x.com", "thread:mid:<a@x>") rather than by
-- the local contact/thread ids, because those are derived from an account id
-- that is a randomUUID() per database — the same mailbox has different ones on a
-- phone and a laptop. See lib/state-sync/model.ts.
--
-- contact_state and thread_state remain what the screens read; they are a
-- PROJECTION of this, re-applied after every sync. That split is what lets a
-- decision about a conversation this device has not synced yet survive until it
-- has: the record is kept here, and lands when the row appears.
CREATE TABLE IF NOT EXISTS local_state (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  field      TEXT NOT NULL,
  -- JSON-encoded, so that null (cleared), false, 0 and "" stay distinguishable
  -- from each other and from "never set".
  value      TEXT,
  ts         INTEGER NOT NULL,
  device     TEXT NOT NULL,
  PRIMARY KEY (account_id, key, field)
);

-- Decisions made on THIS device that have not reached the mailbox yet.
--
-- One row per field, replaced rather than appended: the merge is last-write-wins
-- per field, so only the newest pending value for a field has any effect, and
-- keeping the rest would send a history nobody reads. That also bounds the table
-- by the size of the layer instead of by how often the user fiddles.
CREATE TABLE IF NOT EXISTS state_outbox (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  field      TEXT NOT NULL,
  value      TEXT,
  ts         INTEGER NOT NULL,
  device     TEXT NOT NULL,
  PRIMARY KEY (account_id, key, field)
);
`;

// The mail tables, by name — used to (a) strip/verify them OFF the server disk DB
// and (b) keep wipe lists honest. Order: children before parents (safe to DROP).
export const MAIL_TABLES = [
  "attachments",
  "messages",
  "deleted_messages",
  "drafts",
  "thread_state",
  "threads",
  "contact_state",
  "contacts",
  "sync_state",
  // The local layer is ABOUT the user's mail — the names they gave their
  // correspondents, the subjects they renamed — so it belongs on the same side
  // of the line as the mail itself and is dropped from the server's disk DB.
  "local_state",
  "state_outbox",
] as const;

// The FULL schema (durable + mail) — for the browser OPFS worker and the relay's
// in-`:memory:` DB, both of which hold the real mailbox data.
export const SCHEMA_SQL = DURABLE_SCHEMA_SQL + "\n" + MAIL_SCHEMA_SQL;
