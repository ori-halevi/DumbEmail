// SQLite schema for the DumbEmail cache. Applied idempotently on first open.
// Everything is scoped by account_id (the logged-in mailbox) for isolation.

export const SCHEMA_SQL = `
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
  last_sync_at     INTEGER
);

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
  date             INTEGER NOT NULL,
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
  list_id          TEXT,           -- List-Id: stable "room" id of a mailing list
  auth_results     TEXT,           -- Authentication-Results (DKIM/SPF/DMARC → ✓)
  gm_thrid         TEXT,           -- Gmail X-GM-THRID: authoritative thread id
  gm_labels        TEXT,           -- Gmail X-GM-LABELS (JSON): real, server-side labels
  calendar_json    TEXT,           -- parsed iMIP invite {method,event} (RSVP card)
  rsvp_status      TEXT,           -- our reply: ACCEPTED|DECLINED|TENTATIVE
  -- Currently in the Inbox? (Gmail: has \Inbox label; others: in INBOX mailbox.)
  -- The Inbox-vs-Archived split derives from this: a conversation is "active"
  -- iff any of its messages is in_inbox.
  in_inbox         INTEGER NOT NULL DEFAULT 1,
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

-- Resolved contact photos (the 🟡 local-enrichment layer). NOT account-scoped:
-- a photo depends only on the address/domain (BIMI logo, Gravatar, site favicon),
-- so it's identical for every user and shared across the whole instance. data is
-- NULL when source='none' (a cached negative, so we don't re-probe the network
-- on every render). fetched_at drives TTL re-resolution.
CREATE TABLE IF NOT EXISTS avatar_cache (
  email        TEXT PRIMARY KEY,   -- lowercased address (Gravatar) or @domain key
  source       TEXT NOT NULL,      -- 'bimi' | 'gravatar' | 'favicon' | 'none'
  content_type TEXT,
  data         BLOB,
  fetched_at   INTEGER NOT NULL
);
`;
