// Data-access layer over the SQLite cache. All reads/writes go through here.
import crypto from "node:crypto";
import { statSync } from "node:fs";
import { db } from "./index";
import { THREAD_AGGREGATE_SET, CONTACT_AGGREGATE_SET } from "./aggregate-sql";
import { env } from "../env";
import type {
  AccountRow,
  AttachmentRow,
  AvatarCacheRow,
  ContactRow,
  Direction,
  MessageRow,
  SyncStateRow,
  ThreadRow,
} from "./types";
import { avatarColor, normalizeEmail } from "../utils";

const uuid = () => crypto.randomUUID();

/** Whether a table physically exists in the CURRENT db (disk vs :memory:). The
 *  server disk DB holds only the durable tables (accounts + avatar_cache); the
 *  mail tables live solely in the browser/relay :memory: DBs. So a handful of
 *  functions that can run in EITHER context (account badge, admin stats, cache
 *  wipe) guard their mail-table SQL on this and degrade to 0 / no-op on disk. */
function tableExists(name: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`)
    .get(name);
}

// ── Accounts ────────────────────────────────────────────────────────────────

export function createAccount(input: {
  email: string;
  displayName: string | null;
  imapHost: string;
  imapPort: number;
  appPasswordEnc: string;
  /** Status for a brand-new account. Re-login of an existing account KEEPS its
   * current status (so an admin's approve/suspend decision isn't undone by a
   * re-login). Defaults to 'active' for single-user/dev. */
  status?: string;
}): AccountRow {
  const existing = getAccountByEmail(input.email);
  if (existing) {
    // Refresh the stored credentials but never touch `status` — a pending user
    // re-logging-in must stay pending until the admin approves them.
    db.prepare(
      `UPDATE accounts
         SET app_password_enc = ?, imap_host = ?, imap_port = ?,
             display_name = COALESCE(?, display_name)
       WHERE id = ?`,
    ).run(
      input.appPasswordEnc,
      input.imapHost,
      input.imapPort,
      input.displayName,
      existing.id,
    );
    return getAccountById(existing.id)!;
  }
  const id = uuid();
  db.prepare(
    `INSERT INTO accounts
       (id, email, display_name, imap_host, imap_port, app_password_enc, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.email.toLowerCase(),
    input.displayName,
    input.imapHost,
    input.imapPort,
    input.appPasswordEnc,
    input.status ?? "active",
    Date.now(),
  );
  return getAccountById(id)!;
}

// ── Pre-approvals (operator allowlist) ───────────────────────────────────────
// Emails the admin cleared before the person has signed up. Consumed at first
// login (see the login route), which admits them as 'active' instead of 'pending'.

export interface PreapprovalRow {
  email: string;
  created_at: number;
}

/** Add an email to the pre-approval allowlist (idempotent — re-adding just keeps
 *  the existing entry). Stored lowercased to match the login lookup. */
export function addPreapproval(email: string): void {
  db.prepare(
    `INSERT INTO preapproved_emails (email, created_at) VALUES (?, ?)
       ON CONFLICT(email) DO NOTHING`,
  ).run(email.toLowerCase(), Date.now());
}

/** Remove an email from the allowlist (the admin changed their mind). */
export function removePreapproval(email: string): void {
  db.prepare(`DELETE FROM preapproved_emails WHERE email = ?`).run(email.toLowerCase());
}

/** Every pending pre-approval, newest first — for the admin list. */
export function listPreapprovals(): PreapprovalRow[] {
  return db
    .prepare(`SELECT email, created_at FROM preapproved_emails ORDER BY created_at DESC`)
    .all() as PreapprovalRow[];
}

/** Atomically claim a pre-approval at login: deletes the row and reports whether
 *  it existed, so a matched email is admitted as 'active' AND the entry is spent
 *  (a single sign-up consumes it — it doesn't pre-approve future re-creations). */
export function consumePreapproval(email: string): boolean {
  const res = db
    .prepare(`DELETE FROM preapproved_emails WHERE email = ?`)
    .run(email.toLowerCase());
  return res.changes > 0;
}

/** How many accounts exist at all — used to detect the very first login so a
 *  no-admin deploy can bootstrap instead of dead-locking on the approval gate. */
export function countAccounts(): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM accounts`).get() as { n: number };
  return row.n;
}

export function getAccountByEmail(email: string): AccountRow | undefined {
  return db
    .prepare(`SELECT * FROM accounts WHERE email = ?`)
    .get(email.toLowerCase()) as AccountRow | undefined;
}

export function getAccountById(id: string): AccountRow | undefined {
  return db.prepare(`SELECT * FROM accounts WHERE id = ?`).get(id) as
    | AccountRow
    | undefined;
}

/** Count of unread incoming messages for an account — the badge shown next to
 *  each account in the multi-account switcher. Mirrors what the user can actually
 *  see as actionable: excludes muted, archived and currently-snoozed conversations
 *  (at either the contact or thread level), so a wall of muted newsletters can't
 *  inflate the badge to disagree with the per-chat list. */
export function getUnreadCount(id: string, now: number = Date.now()): number {
  // On the server disk DB there are no messages (mail lives in the browser), so
  // the badge is computed client-side from OPFS; report 0 here.
  if (!tableExists("messages")) return 0;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages m
         JOIN threads t       ON t.id = m.thread_id
         LEFT JOIN thread_state ts
           ON ts.account_id = m.account_id AND ts.thread_id = m.thread_id
         LEFT JOIN contact_state cs
           ON cs.account_id = m.account_id AND cs.contact_id = m.contact_id
        WHERE m.account_id = ? AND m.seen = 0 AND m.direction = 'in'
          AND COALESCE(ts.muted, 0) = 0 AND COALESCE(ts.archived, 0) = 0
          AND COALESCE(cs.muted, 0) = 0 AND COALESCE(cs.archived, 0) = 0
          AND COALESCE(ts.snoozed_until, 0) <= ?
          AND COALESCE(cs.snoozed_until, 0) <= ?`,
    )
    .get(id, now, now) as { n: number } | undefined;
  return row?.n ?? 0;
}

export function markAccountSynced(id: string): void {
  // Recover an 'error' account on a good sync, but leave 'pending'/'suspended'
  // (admin-gated states) untouched — a sync must never self-approve an account.
  db.prepare(
    `UPDATE accounts
        SET last_sync_at = ?,
            status = CASE WHEN status = 'error' THEN 'active' ELSE status END
      WHERE id = ?`,
  ).run(Date.now(), id);
}

export function setAccountStatus(id: string, status: string): void {
  db.prepare(`UPDATE accounts SET status = ? WHERE id = ?`).run(status, id);
}

/**
 * Flag a transient sync failure WITHOUT touching admin-gated states. Only an
 * 'active' account drops to 'error' (cleared again by markAccountSynced on the
 * next good sync). If an admin suspended/re-pended the account mid-sync, that
 * decision wins — a failing sync must never resurrect a suspended account.
 */
export function markAccountSyncError(id: string): void {
  db.prepare(
    `UPDATE accounts SET status = 'error' WHERE id = ? AND status = 'active'`,
  ).run(id);
}

/** Update the account's display name (the name shown on mail the user sends). */
export function setAccountDisplayName(id: string, displayName: string | null): void {
  const name = displayName?.trim() || null;
  db.prepare(`UPDATE accounts SET display_name = ? WHERE id = ?`).run(name, id);
}

/** Delete an account and (via ON DELETE CASCADE) all of its cached data. */
export function deleteAccount(id: string): void {
  db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id);
}

/** Purge the cached avatar row for one address. The avatar cache is shared
 *  instance-wide and keyed by address/domain (public logos/Gravatars), so it
 *  isn't account-scoped and doesn't cascade with the account. "Forget me" calls
 *  this for the user's OWN address — the one row in it that is personally theirs
 *  — so the wipe leaves no trace of them. No-op if nothing was cached. */
export function deleteAvatarFor(email: string): void {
  db.prepare(`DELETE FROM avatar_cache WHERE email = ?`).run(normalizeEmail(email));
}

/** Read the account's stored UI preferences (language/theme/…), or {} if none. */
export function getAccountPrefs(id: string): Record<string, unknown> {
  const row = db.prepare(`SELECT prefs_json FROM accounts WHERE id = ?`).get(id) as
    | { prefs_json: string | null }
    | undefined;
  if (!row?.prefs_json) return {};
  try {
    const v = JSON.parse(row.prefs_json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Persist the account's UI preferences (the whole prefs object). */
export function saveAccountPrefs(id: string, prefs: Record<string, unknown>): void {
  db.prepare(`UPDATE accounts SET prefs_json = ? WHERE id = ?`).run(
    JSON.stringify(prefs),
    id,
  );
}

// ── Contacts ────────────────────────────────────────────────────────────────

export function upsertContact(
  accountId: string,
  email: string,
  name: string | null,
): string {
  const row = db
    .prepare(
      `INSERT INTO contacts (id, account_id, email, name, avatar_color)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id, email) DO UPDATE SET
         name = COALESCE(NULLIF(excluded.name, ''), contacts.name)
       RETURNING id`,
    )
    .get(uuid(), accountId, email.toLowerCase(), name, avatarColor(email)) as {
    id: string;
  };
  return row.id;
}

export function getContact(accountId: string, contactId: string): ContactRow | undefined {
  // LEFT JOIN the local state so single-contact reads (chat header, profile)
  // carry the user's custom name (alias) alongside the real identity.
  return db
    .prepare(
      `SELECT c.*, cs.custom_name
         FROM contacts c
         LEFT JOIN contact_state cs
           ON cs.account_id = c.account_id AND cs.contact_id = c.id
        WHERE c.account_id = ? AND c.id = ?`,
    )
    .get(accountId, contactId) as ContactRow | undefined;
}

// ── Avatar cache (the 🟡 contact-photo layer; not account-scoped) ─────────────

const AVATAR_TTL_OK_MS = 30 * 24 * 60 * 60 * 1000; // personal photos: re-check monthly
const AVATAR_TTL_LOGO_MS = 7 * 24 * 60 * 60 * 1000; // brand logos: weekly, so a refreshed logo isn't stuck stale
const AVATAR_TTL_NONE_MS = 7 * 24 * 60 * 60 * 1000; // definitive misses: re-probe weekly
const AVATAR_TTL_THROTTLED_MS = 10 * 60 * 1000; // a transient/quota miss: retry in ~10 min

// Domain-level (brand) sources change more often than a person's photo, so they
// expire sooner — a rebranded company logo shouldn't linger for a month.
const LOGO_SOURCES = new Set(["bimi", "brandfetch", "favicon"]);

/** A cached photo for `email`, or undefined if absent OR past its TTL (so the
 *  caller knows to re-resolve). A 'none' row that's still fresh IS returned — it
 *  means "we recently looked and found nothing", which the route serves as a 404.
 *  A 'throttled' row is a transient miss (a source was rate-limited/down) kept
 *  only briefly so we retry soon instead of poisoning the cache for a week. */
export function getFreshAvatar(email: string): AvatarCacheRow | undefined {
  const row = db
    .prepare(`SELECT * FROM avatar_cache WHERE email = ?`)
    .get(normalizeEmail(email)) as AvatarCacheRow | undefined;
  if (!row) return undefined;
  const ttl =
    row.source === "throttled"
      ? AVATAR_TTL_THROTTLED_MS
      : row.source === "none"
        ? AVATAR_TTL_NONE_MS
        : LOGO_SOURCES.has(row.source)
          ? AVATAR_TTL_LOGO_MS
          : AVATAR_TTL_OK_MS;
  return Date.now() - row.fetched_at > ttl ? undefined : row;
}

/** Store a resolved DOMAIN logo, or a negative (`source='none'`, data null).
 *
 *  PRIVACY INVARIANT: the server cache holds ONLY public, domain-keyed assets —
 *  never a personal address. The key MUST be an `@domain` (the avatar route keys
 *  domain logos as `@${domain}` and resolves personal photos ephemerally without
 *  ever calling this). We assert rather than trust the caller, so no future code
 *  path can quietly land a contact's address on the server disk. */
export function putAvatar(
  key: string,
  source: string,
  contentType: string | null,
  data: Buffer | null,
): void {
  const email = normalizeEmail(key);
  if (!email.startsWith("@")) {
    throw new Error(`putAvatar refuses a non-domain key (privacy invariant): ${email}`);
  }
  db.prepare(
    `INSERT INTO avatar_cache (email, source, content_type, data, fetched_at)
       VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       source = excluded.source,
       content_type = excluded.content_type,
       data = excluded.data,
       fetched_at = excluded.fetched_at`,
  ).run(email, source, contentType, data, Date.now());
}

/** Every IMAP UID we already hold for a mailbox — to skip re-importing on a
 *  server-side search. */
export function listMailboxUids(accountId: string, mailbox: string): number[] {
  return (
    db
      .prepare(`SELECT imap_uid FROM messages WHERE account_id = ? AND mailbox = ?`)
      .all(accountId, mailbox) as { imap_uid: number }[]
  ).map((r) => r.imap_uid);
}

// ── Threads ─────────────────────────────────────────────────────────────────

export function upsertThread(
  accountId: string,
  contactId: string,
  threadKey: string,
  subject: string | null,
  // Gmail X-GM-THRID, when known (the ingest path passes it). Denormalized onto the
  // thread so getThreadByGmThrid resolves a drifted reply by a single-table lookup,
  // independent of whether the establishing message's stub is in the relay's
  // hydration window. COALESCE means the first message to carry a THRID sets it and
  // later ones never clobber it. The send/compose path has no THRID yet → omitted
  // (stays NULL until the server copy syncs back carrying it).
  gmThrid: string | null = null,
): string {
  const row = db
    .prepare(
      `INSERT INTO threads (id, account_id, contact_id, thread_key, subject, gm_thrid)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, thread_key) DO UPDATE SET
         subject  = COALESCE(threads.subject, excluded.subject),
         gm_thrid = COALESCE(threads.gm_thrid, excluded.gm_thrid)
       RETURNING id`,
    )
    .get(uuid(), accountId, contactId, threadKey, subject, gmThrid) as { id: string };
  return row.id;
}

// A contact's own conversations are its *direct* (1:1) threads only. A thread
// that grew into a group (is_group = 1) lives in the Groups tab, not under the
// contact who happens to be its owner — its contact_id never moves, so without
// this filter a converted (or freshly-composed) group would leak back in here.
export function listThreadsByContact(accountId: string, contactId: string): ThreadRow[] {
  return db
    .prepare(
      // message_count > 0 hides "ghost" threads left empty after a server-side
      // expunge pruned their last message (recompute zeroes the row but can't
      // know to drop it) — an empty conversation should never appear in the list.
      `SELECT * FROM threads
        WHERE account_id = ? AND contact_id = ? AND is_group = 0 AND message_count > 0
        ORDER BY (last_message_at IS NULL), last_message_at DESC`,
    )
    .all(accountId, contactId) as ThreadRow[];
}

/** Look up a thread by its stable key — so all messages of one conversation
 *  share a single contact (the thread's owner), even across reply-all. */
export function getThreadByKey(accountId: string, threadKey: string): ThreadRow | undefined {
  return db
    .prepare(`SELECT * FROM threads WHERE account_id = ? AND thread_key = ?`)
    .get(accountId, threadKey) as ThreadRow | undefined;
}

/**
 * Find the thread we've already filed a Gmail message under, by its X-GM-THRID.
 * Gmail's own thread id is authoritative, so a later message carrying the same
 * THRID joins that exact conversation even when its References/subject would key
 * it elsewhere — matching what Gmail itself shows. Returns the first such thread.
 */
export function getThreadByGmThrid(
  accountId: string,
  gmThrid: string,
): ThreadRow | undefined {
  // Prefer the THRID denormalized onto the thread row — a single-table lookup that
  // resolves even when the conversation's establishing message isn't in the relay's
  // hydrated stub window (the fragility that split same-THRID mail into two topics).
  const direct = db
    .prepare(`SELECT * FROM threads WHERE account_id = ? AND gm_thrid = ? LIMIT 1`)
    .get(accountId, gmThrid) as ThreadRow | undefined;
  if (direct) return direct;
  // Fallback for threads written before gm_thrid lived on the row (column still NULL):
  // find it via a message we filed under this THRID. They self-heal — the next
  // message to re-file through upsertThread's COALESCE stamps the thread column.
  return db
    .prepare(
      `SELECT t.* FROM threads t
         JOIN messages m ON m.thread_id = t.id
        WHERE m.account_id = ? AND m.gm_thrid = ?
        LIMIT 1`,
    )
    .get(accountId, gmThrid) as ThreadRow | undefined;
}

export function getThread(accountId: string, threadId: string): ThreadRow | undefined {
  // LEFT JOIN the local state so the chat header carries the group's custom name
  // (alias) alongside the real subject.
  return db
    .prepare(
      `SELECT t.*, ts.custom_name, ts.muted, ts.archived, ts.silent_bcc,
              EXISTS(SELECT 1 FROM messages m
                      WHERE m.thread_id = t.id AND m.in_inbox = 1) AS in_inbox
         FROM threads t
         LEFT JOIN thread_state ts
           ON ts.account_id = t.account_id AND ts.thread_id = t.id
        WHERE t.account_id = ? AND t.id = ?`,
    )
    .get(accountId, threadId) as ThreadRow | undefined;
}

/** A silent member of a conversation — an address auto-Bcc'd on every outgoing
 *  message in the thread. Lives on the 🟡 local layer; never enters the visible
 *  roster (see recomputeThreadParticipants, which reads only to/cc). */
export interface SilentMember {
  address: string;
  name: string | null;
}

/** This thread's silent members (empty when none). */
export function getThreadSilentBcc(accountId: string, threadId: string): SilentMember[] {
  const row = db
    .prepare(`SELECT silent_bcc FROM thread_state WHERE account_id = ? AND thread_id = ?`)
    .get(accountId, threadId) as { silent_bcc: string | null } | undefined;
  if (!row?.silent_bcc) return [];
  try {
    const arr = JSON.parse(row.silent_bcc);
    return Array.isArray(arr)
      ? arr
          .filter((x) => x && typeof x.address === "string")
          .map((x) => ({ address: x.address as string, name: x.name ?? null }))
      : [];
  } catch {
    return [];
  }
}

// ── Messages ──────────────────────────────────────────────────────────────

export interface InsertMessageInput {
  accountId: string;
  threadId: string;
  contactId: string;
  mailbox: string;
  imapUid: number;
  messageId: string | null;
  inReplyTo: string | null;
  refs: string | null;
  fromEmail: string | null;
  fromName: string | null;
  toJson: string | null;
  ccJson: string | null;
  subject: string | null;
  date: number;
  // IMAP INTERNALDATE (real mailbox receive time). The ordering ground truth; the
  // `date` header above is display-only. NULL only when the server omits it.
  internalDate: number | null;
  direction: Direction;
  snippet: string | null;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  attachmentsJson: string | null;
  listUnsubscribe: string | null;
  // List-Unsubscribe-Post: present (and only ever "List-Unsubscribe=One-Click")
  // when the sender supports RFC 8058 — the licence to unsubscribe by POST.
  listUnsubscribePost: string | null;
  listId: string | null;
  authResults: string | null;
  gmThrid: string | null;
  gmLabels: string | null;
  // Disposition-Notification-To on an incoming message: the address its sender
  // asks us to notify when we read it (a read-receipt request). NULL when absent.
  dnTo: string | null;
  // Whether this message is currently in the Inbox (Gmail: has the \Inbox label;
  // others: lives in the INBOX mailbox). Drives the Inbox-vs-Archived split.
  inInbox: boolean;
  // IMAP RFC822.SIZE (full message bytes), captured from the envelope fetch. NULL
  // when the server omitted it; openThread falls back to a size FETCH for those.
  rfc822Size: number | null;
  // Does the BODYSTRUCTURE carry a text/html part? Lets a body that lands without
  // its html be recognised as broken and re-fetched (see getMessagesMissingBody).
  hasHtmlPart: boolean;
}

/** True if this Message-ID was "deleted for me" — so sync must not re-import it. */
function isMessageTombstoned(accountId: string, messageId: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM deleted_messages WHERE account_id = ? AND message_id = ?`)
    .get(accountId, messageId);
}

/** Record "deleted for me" tombstones so a later re-sync can't bring the messages
 *  back. No-ops on null/blank ids (a message with no RFC Message-ID can't recur). */
export function tombstoneMessageIds(
  accountId: string,
  messageIds: (string | null | undefined)[],
): void {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO deleted_messages (account_id, message_id, deleted_at)
       VALUES (?, ?, ?)`,
  );
  const now = Date.now();
  for (const id of messageIds) if (id) stmt.run(accountId, id, now);
}

/** Insert a message envelope if not already present. Returns true if inserted. */
export function insertMessageEnvelope(m: InsertMessageInput): boolean {
  // A message the user deleted "for me" must never reappear on a later sync that
  // re-encounters it on the server (e.g. a UIDVALIDITY rollover or a restore).
  if (m.messageId && isMessageTombstoned(m.accountId, m.messageId)) return false;
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO messages
        (id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id,
         in_reply_to, refs, from_email, from_name, to_json, cc_json, subject,
         date, internal_date, direction, snippet, has_body, seen, flagged, has_attachments, attachments_json,
         list_unsubscribe, list_unsubscribe_post, list_id, auth_results, gm_thrid, gm_labels,
         dn_to, in_inbox, rfc822_size, has_html_part)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      uuid(),
      m.accountId,
      m.threadId,
      m.contactId,
      m.mailbox,
      m.imapUid,
      m.messageId,
      m.inReplyTo,
      m.refs,
      m.fromEmail,
      m.fromName,
      m.toJson,
      m.ccJson,
      m.subject,
      m.date,
      m.internalDate,
      m.direction,
      m.snippet,
      m.seen ? 1 : 0,
      m.flagged ? 1 : 0,
      m.hasAttachments ? 1 : 0,
      m.attachmentsJson,
      m.listUnsubscribe,
      m.listUnsubscribePost,
      m.listId,
      m.authResults,
      m.gmThrid,
      m.gmLabels,
      m.dnTo,
      m.inInbox ? 1 : 0,
      m.rfc822Size,
      m.hasHtmlPart ? 1 : 0,
    );
  if (res.changes > 0) return true;
  // Already cached. If the server now reports this same RFC message in a DIFFERENT
  // mailbox, it was MOVED (e.g. archived/un-archived in another client) — adopt its
  // new mailbox/UID/Inbox state, since INSERT OR IGNORE left the stale row behind.
  // Scoped to received mail (our sent messages keep a conversation active until
  // it's explicitly archived) and to real cross-mailbox moves; for Gmail (single
  // All-Mail sync) the mailbox never differs, so this only ever fires off-Gmail.
  if (m.messageId && m.imapUid > 0 && m.direction === "in") {
    const existing = db
      .prepare(`SELECT id, mailbox FROM messages WHERE account_id = ? AND message_id = ?`)
      .get(m.accountId, m.messageId) as { id: string; mailbox: string } | undefined;
    if (existing && existing.mailbox !== m.mailbox) {
      db.prepare(
        `UPDATE messages SET mailbox = ?, imap_uid = ?, in_inbox = ? WHERE id = ?`,
      ).run(m.mailbox, m.imapUid, m.inInbox ? 1 : 0, existing.id);
    }
  }
  return false;
}

/**
 * Set a thread's derived sender_type. Never downgrades an automated
 * classification back to "person" (one stray human-looking reply on a
 * newsletter shouldn't reclassify the whole channel); non-person always wins.
 */
export function setThreadSenderType(threadId: string, type: string): void {
  if (type === "person") {
    db.prepare(
      `UPDATE threads SET sender_type = COALESCE(sender_type, 'person') WHERE id = ?`,
    ).run(threadId);
  } else {
    db.prepare(`UPDATE threads SET sender_type = ? WHERE id = ?`).run(type, threadId);
  }
}

/** Same non-downgrading rule, at the contact level — drives the main-list tabs. */
export function setContactSenderType(contactId: string, type: string): void {
  if (type === "person") {
    db.prepare(
      `UPDATE contacts SET sender_type = COALESCE(sender_type, 'person') WHERE id = ?`,
    ).run(contactId);
  } else {
    db.prepare(`UPDATE contacts SET sender_type = ? WHERE id = ?`).run(type, contactId);
  }
}

/**
 * Force a contact (and the conversation we just replied in) to 'person',
 * overriding any earlier channel/bot tag. The automatic classification is
 * deliberately one-way (a stray human-looking reply shouldn't un-tag a
 * newsletter), but a message the USER actively sends is the strongest possible
 * signal of a real back-and-forth — so a person mistakenly latched into
 * Channels/Bots (e.g. a colleague who first mailed via a list) becomes
 * reachable again in the main Chats tab. This is the only sanctioned downgrade.
 */
export function markContactAsPerson(contactId: string, threadId?: string): void {
  db.prepare(`UPDATE contacts SET sender_type = 'person' WHERE id = ?`).run(contactId);
  if (threadId) {
    db.prepare(`UPDATE threads SET sender_type = 'person' WHERE id = ?`).run(threadId);
  }
}

/** Insert a message we just sent (already has its body). Returns the row. */
export function insertSentMessage(m: {
  accountId: string;
  threadId: string;
  contactId: string;
  messageId: string;
  inReplyTo: string | null;
  refs: string | null;
  fromEmail: string;
  fromName: string | null;
  toJson: string;
  ccJson: string | null;
  bccJson: string | null;
  subject: string | null;
  date: number;
  bodyText: string;
  bodyHtml: string | null;
  snippet: string | null;
  attachmentsJson: string | null;
  hasAttachments: boolean;
  // We attached a Disposition-Notification-To header asking for a read receipt.
  receiptRequested?: boolean;
}): MessageRow {
  const id = uuid();
  db.prepare(
    `INSERT OR IGNORE INTO messages
       (id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id,
        in_reply_to, refs, from_email, from_name, to_json, cc_json, subject,
        date, internal_date, direction, snippet, body_text, body_html, has_body, seen, flagged,
        has_attachments, attachments_json, bcc_json, send_state, receipt_requested, has_html_part)
     VALUES (?, ?, ?, ?, 'Sent', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'out', ?, ?, ?, 1, 1, 0, ?, ?, ?, 'sent', ?, ?)`,
  ).run(
    id,
    m.accountId,
    m.threadId,
    m.contactId,
    m.messageId,
    m.inReplyTo,
    m.refs,
    m.fromEmail,
    m.fromName,
    m.toJson,
    m.ccJson,
    m.subject,
    m.date,
    m.date, // internal_date: a message we just sent landed in the mailbox now → its send time
    m.snippet,
    m.bodyText,
    m.bodyHtml,
    m.hasAttachments ? 1 : 0,
    m.attachmentsJson,
    m.bccJson,
    m.receiptRequested ? 1 : 0,
    // We composed it — no re-fetch is ever needed to learn whether it has html.
    m.bodyHtml && m.bodyHtml.trim() ? 1 : 0,
  );
  return (db
    .prepare(`SELECT * FROM messages WHERE account_id = ? AND message_id = ?`)
    .get(m.accountId, m.messageId)) as MessageRow;
}

/**
 * Record that an incoming MDN (read receipt) confirmed the recipient read one of
 * OUR sent messages. Matched by the original RFC Message-ID the MDN references.
 * Scoped to outgoing mail and only set once (first confirmation wins) so a
 * duplicate/late MDN can't rewrite the read time. Returns true if it matched a
 * tracked message — lets the caller suppress the MDN only when it's actually ours.
 */
export function markReadReceipt(accountId: string, messageId: string, at: number): boolean {
  const res = db
    .prepare(
      `UPDATE messages SET read_receipt_at = ?
         WHERE account_id = ? AND message_id = ? AND direction = 'out'
           AND read_receipt_at IS NULL`,
    )
    .run(at, accountId, messageId);
  return res.changes > 0;
}

/**
 * Mark one of OUR sent messages as bounced (a DSN reported it undeliverable),
 * matched by the original RFC Message-ID the bounce references. Scoped to
 * outgoing mail; won't overwrite a message already marked bounced. Returns true
 * if it matched a tracked message — lets the caller suppress the mailer-daemon
 * mail only when the bounce was actually attributed to a message we sent.
 */
export function markBounced(accountId: string, messageId: string): boolean {
  const res = db
    .prepare(
      `UPDATE messages SET send_state = 'bounced'
         WHERE account_id = ? AND message_id = ? AND direction = 'out'
           AND send_state IS NOT 'bounced'`,
    )
    .run(accountId, messageId);
  return res.changes > 0;
}

/** Record that we've sent our own read receipt (MDN) for an incoming message that
 *  asked for one — so the "confirm read" affordance disappears and we never double-send. */
export function markMdnSent(accountId: string, messageId: string): void {
  db.prepare(
    `UPDATE messages SET mdn_sent = 1 WHERE account_id = ? AND id = ?`,
  ).run(accountId, messageId);
}

/** Attach the human-readable failure reason (parsed from a DSN's body) to a
 *  bounced sent message. Best-effort enrichment of an already-bounced row. */
export function setBounceReason(accountId: string, messageId: string, reason: string): void {
  db.prepare(
    `UPDATE messages SET bounce_reason = ?
       WHERE account_id = ? AND message_id = ? AND direction = 'out'`,
  ).run(reason, accountId, messageId);
}

export function messageIdExists(accountId: string, messageId: string): boolean {
  const r = db
    .prepare(`SELECT 1 FROM messages WHERE account_id = ? AND message_id = ?`)
    .get(accountId, messageId);
  return !!r;
}

export function getThreadMessages(accountId: string, threadId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ?
        ORDER BY COALESCE(internal_date, date) ASC`,
    )
    .all(accountId, threadId) as MessageRow[];
}

export function getMessage(accountId: string, messageId: string): MessageRow | undefined {
  return db
    .prepare(`SELECT * FROM messages WHERE account_id = ? AND id = ?`)
    .get(accountId, messageId) as MessageRow | undefined;
}

export function setMessageBody(
  id: string,
  bodyText: string | null,
  bodyHtml: string | null,
  snippet: string | null,
  attachmentsJson: string | null,
  hasAttachments: boolean,
  calendarJson: string | null,
): void {
  db.prepare(
    `UPDATE messages
       SET body_text = ?, body_html = ?, has_body = 1,
           snippet = COALESCE(NULLIF(?, ''), snippet),
           attachments_json = ?, has_attachments = ?, calendar_json = ?,
           has_html_part = ?
     WHERE id = ?`,
    // has_html_part is overwritten with what the PARSE actually produced — the
    // ground truth for rendering, and what makes the self-heal converge: a message
    // whose BODYSTRUCTURE promised html but really has none settles at 0 after one
    // re-fetch instead of being re-downloaded on every open.
  ).run(
    bodyText,
    bodyHtml,
    snippet,
    attachmentsJson,
    hasAttachments ? 1 : 0,
    calendarJson,
    bodyHtml && bodyHtml.trim() ? 1 : 0,
    id,
  );
}

/** Addresses we can legitimately send "as": the account address plus any we've
 *  actually sent from before (e.g. Gmail "send mail as" aliases). Zero-config —
 *  discovered from Sent history rather than a settings screen. */
export function listSendAsAddresses(accountId: string): string[] {
  const acct = (
    db.prepare(`SELECT email FROM accounts WHERE id = ?`).get(accountId) as
      | { email: string }
      | undefined
  )?.email;
  const set = new Set<string>();
  if (acct) set.add(acct.toLowerCase());
  // The Sent-history scan needs the messages table (relay :memory: context). On
  // the server disk DB there is none, so fall back to just the account's address.
  if (tableExists("messages")) {
    const rows = db
      .prepare(
        `SELECT DISTINCT lower(from_email) AS e FROM messages
          WHERE account_id = ? AND direction = 'out' AND from_email IS NOT NULL`,
      )
      .all(accountId) as { e: string }[];
    for (const r of rows) if (r.e) set.add(r.e);
  }
  return [...set];
}

/** Store one downloaded attachment part (blob + metadata). Idempotent per part. */
export function insertAttachment(a: {
  accountId: string;
  messageId: string;
  idx: number;
  filename: string | null;
  contentType: string | null;
  size: number;
  inline: boolean;
  contentId: string | null;
  data: Buffer;
}): void {
  db.prepare(
    `INSERT OR IGNORE INTO attachments
       (id, account_id, message_id, idx, filename, content_type, size, inline, content_id, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uuid(),
    a.accountId,
    a.messageId,
    a.idx,
    a.filename,
    a.contentType,
    a.size,
    a.inline ? 1 : 0,
    a.contentId,
    a.data,
  );
}

/** Fetch one attachment part by message + index, scoped to the account. */
export function getAttachment(
  accountId: string,
  messageId: string,
  idx: number,
): AttachmentRow | undefined {
  return db
    .prepare(
      `SELECT * FROM attachments
        WHERE account_id = ? AND message_id = ? AND idx = ?`,
    )
    .get(accountId, messageId, idx) as AttachmentRow | undefined;
}

/**
 * Inline attachment parts (with their bytes) for a whole thread's messages. Lets
 * the relay ship the cid: images it ALREADY downloaded while fetching bodies, so
 * the client renders them without a second IMAP round-trip per image (which would
 * re-pay the full connect + mailbox-SELECT cost). Only parts that embed in the body
 * (inline = 1, set from a live cid reference at fetch time) and that actually have
 * cached bytes; chips (inline = 0) stay on the lazy per-part path.
 */
export function getInlineAttachmentsForThread(
  accountId: string,
  threadId: string,
): { message_id: string; idx: number; content_type: string | null; data: Buffer | null }[] {
  return db
    .prepare(
      `SELECT a.message_id, a.idx, a.content_type, a.data
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
        WHERE m.account_id = ? AND m.thread_id = ? AND a.inline = 1 AND a.data IS NOT NULL`,
    )
    .all(accountId, threadId) as {
    message_id: string;
    idx: number;
    content_type: string | null;
    data: Buffer | null;
  }[];
}

/** Messages in a thread that still lack a full — or a FAITHFUL — body (lazy fetch). */
export function getMessagesMissingBody(accountId: string, threadId: string): MessageRow[] {
  // Re-fetch not only messages with no body yet (has_body = 0) but also ones
  // whose stored body is mojibake — i.e. holds the U+FFFD replacement char,
  // the fingerprint of a charset that was mis-decoded on a previous sync (e.g.
  // an undeclared windows-1255 Hebrew body decoded as UTF-8). The replacement
  // is lossy, so the only repair is pulling the raw message again and re-parsing
  // it through the charset-aware parseMail. Requires imap_uid > 0 (server-backed,
  // so it can actually be re-fetched).
  const REPLACEMENT = "�";
  // …and ones stored WITHOUT their html even though the message has an html part.
  // A body fetch that ends early (an aborted/stalled connection: exactly when the
  // user restarts the app mid-"loading messages") can parse to text-only — the
  // text/plain part comes first in a multipart/alternative — and we'd persist that
  // with has_body = 1. The user is then permanently stuck reading a designed HTML
  // mail as a wall of raw text (entities, tracking URLs and all), with nothing to
  // re-trigger the fetch. has_html_part makes that state detectable and self-healing;
  // setMessageBody rewrites it from the parse, so each row repairs at most once.
  //
  // has_html_part IS NULL = a row synced before the column existed. Those can't be
  // asked, so use a conservative shape test instead: a text-only body whose raw
  // message is far bigger than the text it produced is a mail that lost something
  // (a genuine plain-text mail is roughly headers + that text). Attachments are
  // excluded — they explain the extra bytes honestly and would be re-downloaded.
  const LEGACY_SIZE_RATIO = 3;
  const LEGACY_HEADER_BYTES = 2000;
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ?
          AND ( has_body = 0
                OR ( imap_uid > 0
                     AND ( instr(COALESCE(body_text, ''), ?) > 0
                           OR instr(COALESCE(body_html, ''), ?) > 0 ) )
                OR ( imap_uid > 0 AND has_body = 1 AND TRIM(COALESCE(body_html, '')) = ''
                     AND ( has_html_part = 1
                           OR ( has_html_part IS NULL
                                AND has_attachments = 0
                                AND rfc822_size IS NOT NULL
                                AND rfc822_size > ? * (LENGTH(COALESCE(body_text, '')) + ?) ) ) ) )
        ORDER BY COALESCE(internal_date, date) ASC`,
    )
    .all(
      accountId,
      threadId,
      REPLACEMENT,
      REPLACEMENT,
      LEGACY_SIZE_RATIO,
      LEGACY_HEADER_BYTES,
    ) as MessageRow[];
}

/** Unread, server-backed messages of a thread (for propagating \Seen to IMAP). */
export function getUnseenThreadMessages(accountId: string, threadId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ? AND seen = 0 AND imap_uid > 0`,
    )
    .all(accountId, threadId) as MessageRow[];
}

/** Toggle a single message's star/flag locally. Returns true if it changed. */
export function setMessageFlaggedLocal(
  accountId: string,
  messageId: string,
  flagged: boolean,
): boolean {
  const res = db
    .prepare(`UPDATE messages SET flagged = ? WHERE account_id = ? AND id = ?`)
    .run(flagged ? 1 : 0, accountId, messageId);
  return res.changes > 0;
}

/** Mark every message of a thread as read. Returns how many rows changed. */
export function markThreadRead(accountId: string, threadId: string): number {
  const res = db
    .prepare(
      `UPDATE messages SET seen = 1
        WHERE account_id = ? AND thread_id = ? AND seen = 0`,
    )
    .run(accountId, threadId);
  return res.changes;
}

/**
 * Mark a thread UNREAD: clear \Seen on its single latest INCOMING message — the
 * one "reminder dot" (we never inflate the badge to the whole conversation).
 * Returns that message (so the sync layer can mirror \Seen-off to IMAP) or null
 * when there's nothing incoming to flag.
 */
export function markThreadUnread(accountId: string, threadId: string): MessageRow | null {
  const row = db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ? AND direction = 'in'
        ORDER BY COALESCE(internal_date, date) DESC LIMIT 1`,
    )
    .get(accountId, threadId) as MessageRow | undefined;
  if (!row) return null;
  db.prepare(`UPDATE messages SET seen = 0 WHERE id = ?`).run(row.id);
  return row;
}

/** Unseen, server-backed incoming messages across a contact's 1:1 (non-group)
 *  threads — for propagating \Seen when marking the whole chat read. */
export function getUnseenContactMessages(accountId: string, contactId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT m.* FROM messages m JOIN threads t ON t.id = m.thread_id
        WHERE m.account_id = ? AND m.contact_id = ? AND t.is_group = 0
          AND m.seen = 0 AND m.imap_uid > 0`,
    )
    .all(accountId, contactId) as MessageRow[];
}

/** Mark every 1:1 (non-group) message of a contact read locally. Mirrors
 *  markThreadRead but scoped to the contact's direct threads. */
export function markContactRead(accountId: string, contactId: string): number {
  const res = db
    .prepare(
      `UPDATE messages SET seen = 1
        WHERE account_id = ? AND seen = 0
          AND thread_id IN (
            SELECT id FROM threads
             WHERE account_id = ? AND contact_id = ? AND is_group = 0)`,
    )
    .run(accountId, accountId, contactId);
  return res.changes;
}

/** Mark a contact's 1:1 chat UNREAD: clear \Seen on its single latest incoming
 *  message (across the contact's non-group threads). Returns that message (for
 *  IMAP mirroring) or null. */
export function markContactUnread(accountId: string, contactId: string): MessageRow | null {
  const row = db
    .prepare(
      `SELECT m.* FROM messages m JOIN threads t ON t.id = m.thread_id
        WHERE m.account_id = ? AND m.contact_id = ? AND t.is_group = 0 AND m.direction = 'in'
        ORDER BY COALESCE(m.internal_date, m.date) DESC LIMIT 1`,
    )
    .get(accountId, contactId) as MessageRow | undefined;
  if (!row) return null;
  db.prepare(`UPDATE messages SET seen = 0 WHERE id = ?`).run(row.id);
  return row;
}

// ── Reconciliation (refresh flags / drop expunged messages) ─────────────────

/** Server-backed messages of a mailbox at/above a UID (for flag/expunge sync). */
export function getMessagesInRange(
  accountId: string,
  mailbox: string,
  lowUid: number,
): MessageRow[] {
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND mailbox = ? AND imap_uid >= ? AND imap_uid > 0`,
    )
    .all(accountId, mailbox, lowUid) as MessageRow[];
}

/** Apply server flag state to a cached message. Returns true if anything changed. */
export function updateMessageFlagsByUid(
  accountId: string,
  mailbox: string,
  uid: number,
  seen: boolean,
  flagged: boolean,
): boolean {
  const res = db
    .prepare(
      `UPDATE messages SET seen = ?, flagged = ?
        WHERE account_id = ? AND mailbox = ? AND imap_uid = ?
          AND (seen <> ? OR flagged <> ?)`,
    )
    .run(seen ? 1 : 0, flagged ? 1 : 0, accountId, mailbox, uid, seen ? 1 : 0, flagged ? 1 : 0);
  return res.changes > 0;
}

export function deleteMessageById(id: string): void {
  db.prepare(`DELETE FROM messages WHERE id = ?`).run(id);
}

/** Wipe a mailbox's cached messages (used when IMAP UIDVALIDITY rolls over). */
export function deleteMailboxMessages(accountId: string, mailbox: string): void {
  db.prepare(`DELETE FROM messages WHERE account_id = ? AND mailbox = ?`).run(accountId, mailbox);
}

// ── Sent-message reconciliation (Message-ID rewrite dedup) ──────────────────

/** Locally-mirrored sent messages that have not yet been matched to a server
 *  copy (imap_uid = 0). Used to adopt the server's identity instead of
 *  inserting a duplicate when providers rewrite the Message-ID. */
export function getPendingSentMessages(accountId: string, threadId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ? AND direction = 'out' AND imap_uid = 0`,
    )
    .all(accountId, threadId) as MessageRow[];
}

/** Re-point a locally-mirrored sent message at its real server copy. */
export function adoptServerIdentity(
  id: string,
  serverMessageId: string,
  mailbox: string,
  imapUid: number,
  hasAttachments: boolean,
): void {
  db.prepare(
    `UPDATE messages
       SET message_id = ?, mailbox = ?, imap_uid = ?, has_attachments = ?
     WHERE id = ?`,
  ).run(serverMessageId, mailbox, imapUid, hasAttachments ? 1 : 0, id);
}

// ── Aggregates (recomputed after a sync batch) ────────────────────────────

export function recomputeThread(threadId: string): void {
  db.prepare(
    `UPDATE threads SET ${THREAD_AGGREGATE_SET},
       subject         = COALESCE(subject, (SELECT subject FROM messages WHERE thread_id = threads.id ORDER BY COALESCE(internal_date, date) ASC LIMIT 1))
     WHERE id = ?`,
  ).run(threadId);
}

interface AddrJson {
  name: string | null;
  address: string | null;
}

function parseAddrArray(json: string | null): AddrJson[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/**
 * Recompute a thread's participant set (everyone but the account) and whether
 * it's a group. Driven off the messages' from/to/cc so reply-all chains light
 * up as group conversations. Run alongside recomputeThread.
 */
export function recomputeThreadParticipants(threadId: string): void {
  const t = db
    .prepare(`SELECT account_id FROM threads WHERE id = ?`)
    .get(threadId) as { account_id: string } | undefined;
  if (!t) return;
  const acct = db
    .prepare(`SELECT email FROM accounts WHERE id = ?`)
    .get(t.account_id) as { email: string } | undefined;
  const self = normalizeEmail(acct?.email);

  const msgs = db
    .prepare(
      `SELECT from_email, from_name, to_json, cc_json FROM messages WHERE thread_id = ?`,
    )
    .all(threadId) as {
    from_email: string | null;
    from_name: string | null;
    to_json: string | null;
    cc_json: string | null;
  }[];

  // Keyed by normalized address; keep the first real display name we see.
  const people = new Map<string, AddrJson>();
  const add = (address: string | null | undefined, name: string | null | undefined) => {
    const a = normalizeEmail(address);
    if (!a || a === self) return;
    const existing = people.get(a);
    const nm = name?.trim() || null;
    if (!existing) people.set(a, { address: a, name: nm });
    else if (!existing.name && nm) existing.name = nm;
  };
  for (const m of msgs) {
    add(m.from_email, m.from_name);
    for (const x of parseAddrArray(m.to_json)) add(x.address, x.name);
    for (const x of parseAddrArray(m.cc_json)) add(x.address, x.name);
  }

  const participants = [...people.values()];
  db.prepare(`UPDATE threads SET participants_json = ?, is_group = ? WHERE id = ?`).run(
    participants.length ? JSON.stringify(participants) : null,
    participants.length >= 2 ? 1 : 0,
    threadId,
  );
}

export function recomputeContact(contactId: string): void {
  // Scope the contact's 1:1 aggregates to NON-group threads only — see the
  // CONTACT_AGGREGATE_SET doc-comment for why this is a HARD invariant.
  db.prepare(`UPDATE contacts SET ${CONTACT_AGGREGATE_SET} WHERE id = ?`).run(contactId);
}

// ── Deleting topics / groups / contacts (the 🟡 local "delete for me" layer) ──
//
// "Delete" here is honest about email: it clears the conversation from THIS
// mailbox (the server copies are moved to Trash by the sync layer) and can never
// touch the other side's copy. The cache rows are physically dropped — and every
// message's RFC Message-ID is tombstoned first — so a later re-sync can't bring
// the conversation back. A brand-new message (a fresh Message-ID) still arrives
// normally, so a deleted chat naturally "resurrects" the moment someone writes.

/** Light stubs (id + IMAP coordinates) of a thread's messages — the input the
 *  delete path needs to move each server copy to Trash before dropping the rows. */
export interface DeletableMessage {
  id: string;
  mailbox: string;
  imap_uid: number;
  message_id: string | null;
}

export function getThreadMessageStubs(accountId: string, threadId: string): DeletableMessage[] {
  return db
    .prepare(
      `SELECT id, mailbox, imap_uid, message_id
         FROM messages WHERE account_id = ? AND thread_id = ?`,
    )
    .all(accountId, threadId) as DeletableMessage[];
}

/** Light per-mailbox stubs (one row per real server message) for the full-mailbox
 *  expunge sweep: every cached UID, with the thread/contact to re-aggregate when a
 *  ghost is pruned. Excludes uid 0 (local sent mirrors that have no server copy). */
export interface MailboxStub {
  id: string;
  imap_uid: number;
  thread_id: string;
  contact_id: string;
}

export function getMailboxMessageStubs(accountId: string, mailbox: string): MailboxStub[] {
  return db
    .prepare(
      `SELECT id, imap_uid, thread_id, contact_id
         FROM messages
        WHERE account_id = ? AND mailbox = ? AND imap_uid > 0`,
    )
    .all(accountId, mailbox) as MailboxStub[];
}

/** Stubs of a contact's *direct* (1:1) messages — the topics that belong to the
 *  contact alone, excluding any group conversation they merely take part in. */
export function getContactDirectMessageStubs(
  accountId: string,
  contactId: string,
): DeletableMessage[] {
  return db
    .prepare(
      `SELECT m.id, m.mailbox, m.imap_uid, m.message_id
         FROM messages m
         JOIN threads t ON t.id = m.thread_id
        WHERE m.account_id = ? AND m.contact_id = ? AND t.is_group = 0`,
    )
    .all(accountId, contactId) as DeletableMessage[];
}

/** A message stub carrying everything the archive (Inbox in/out) move needs:
 *  where it lives on the server, its direction, and its current Inbox state. */
export interface InboxStub {
  id: string;
  mailbox: string;
  imap_uid: number;
  message_id: string | null;
  direction: string;
  in_inbox: number;
}

export function getThreadInboxStubs(accountId: string, threadId: string): InboxStub[] {
  return db
    .prepare(
      `SELECT id, mailbox, imap_uid, message_id, direction, in_inbox
         FROM messages WHERE account_id = ? AND thread_id = ?`,
    )
    .all(accountId, threadId) as InboxStub[];
}

export function getContactInboxStubs(accountId: string, contactId: string): InboxStub[] {
  return db
    .prepare(
      `SELECT m.id, m.mailbox, m.imap_uid, m.message_id, m.direction, m.in_inbox
         FROM messages m
         JOIN threads t ON t.id = m.thread_id
        WHERE m.account_id = ? AND m.contact_id = ? AND t.is_group = 0`,
    )
    .all(accountId, contactId) as InboxStub[];
}

/** Flip a message's Inbox membership locally, optionally relocating it (a folder
 *  MOVE changes its mailbox + UID; a Gmail label change leaves both alone). */
export function setMessageInbox(
  messageId: string,
  inInbox: boolean,
  loc?: { mailbox: string; imapUid: number },
): void {
  if (loc) {
    db.prepare(
      `UPDATE messages SET in_inbox = ?, mailbox = ?, imap_uid = ? WHERE id = ?`,
    ).run(inInbox ? 1 : 0, loc.mailbox, loc.imapUid, messageId);
  } else {
    db.prepare(`UPDATE messages SET in_inbox = ? WHERE id = ?`).run(
      inInbox ? 1 : 0,
      messageId,
    );
  }
}

/** Drop a contact + its local state once it owns no threads — so no empty chat
 *  lingers in the list after its last topic is gone. A contact still present in a
 *  group keeps a thread, so it survives (the group isn't the user's to delete). */
export function deleteContactIfEmpty(accountId: string, contactId: string): void {
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM threads WHERE account_id = ? AND contact_id = ?`)
    .get(accountId, contactId) as { n: number };
  if (n === 0) {
    db.prepare(`DELETE FROM contact_state WHERE account_id = ? AND contact_id = ?`).run(
      accountId,
      contactId,
    );
    db.prepare(`DELETE FROM contacts WHERE account_id = ? AND id = ?`).run(accountId, contactId);
  }
}

/** Purge one thread (a topic or a whole group) from the cache: tombstone its
 *  messages so a re-sync can't resurrect them, drop the rows + thread + local
 *  state, then recompute the owning contact (and drop it if left empty). */
export function deleteThreadCache(accountId: string, threadId: string): void {
  const thread = db
    .prepare(`SELECT contact_id FROM threads WHERE account_id = ? AND id = ?`)
    .get(accountId, threadId) as { contact_id: string } | undefined;
  if (!thread) return;
  const stubs = getThreadMessageStubs(accountId, threadId);
  transaction(() => {
    tombstoneMessageIds(accountId, stubs.map((s) => s.message_id));
    // Messages + attachments + draft cascade off the thread row; thread_state is
    // dropped explicitly (no FK cascade path back from threads to it here).
    db.prepare(`DELETE FROM messages WHERE account_id = ? AND thread_id = ?`).run(
      accountId,
      threadId,
    );
    db.prepare(`DELETE FROM thread_state WHERE account_id = ? AND thread_id = ?`).run(
      accountId,
      threadId,
    );
    db.prepare(`DELETE FROM threads WHERE account_id = ? AND id = ?`).run(accountId, threadId);
    recomputeContact(thread.contact_id);
    deleteContactIfEmpty(accountId, thread.contact_id);
  });
}

/** Delete a whole contact: every 1:1 topic with them (messages tombstoned so a
 *  re-sync can't bring them back) plus the contact row & state. Group chats the
 *  contact merely takes part in are left intact — they belong to everyone. */
export function deleteContactCache(accountId: string, contactId: string): void {
  const stubs = getContactDirectMessageStubs(accountId, contactId);
  const threads = db
    .prepare(
      `SELECT id FROM threads WHERE account_id = ? AND contact_id = ? AND is_group = 0`,
    )
    .all(accountId, contactId) as { id: string }[];
  transaction(() => {
    tombstoneMessageIds(accountId, stubs.map((s) => s.message_id));
    for (const t of threads) {
      db.prepare(`DELETE FROM messages WHERE account_id = ? AND thread_id = ?`).run(
        accountId,
        t.id,
      );
      db.prepare(`DELETE FROM thread_state WHERE account_id = ? AND thread_id = ?`).run(
        accountId,
        t.id,
      );
      db.prepare(`DELETE FROM threads WHERE account_id = ? AND id = ?`).run(accountId, t.id);
    }
    recomputeContact(contactId);
    deleteContactIfEmpty(accountId, contactId);
  });
}

// ── Sync state ────────────────────────────────────────────────────────────

export function getSyncState(accountId: string, mailbox: string): SyncStateRow | undefined {
  return db
    .prepare(`SELECT * FROM sync_state WHERE account_id = ? AND mailbox = ?`)
    .get(accountId, mailbox) as SyncStateRow | undefined;
}

export function upsertSyncState(s: {
  accountId: string;
  mailbox: string;
  uidValidity: number | null;
  highestUid: number;
  oldestUid: number | null;
  fullyBackfilled: boolean;
}): void {
  db.prepare(
    `INSERT INTO sync_state
       (account_id, mailbox, uid_validity, highest_uid, oldest_uid, fully_backfilled, last_sync_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, mailbox) DO UPDATE SET
       uid_validity     = excluded.uid_validity,
       highest_uid      = MAX(sync_state.highest_uid, excluded.highest_uid),
       oldest_uid       = CASE
                            WHEN sync_state.oldest_uid IS NULL THEN excluded.oldest_uid
                            WHEN excluded.oldest_uid IS NULL THEN sync_state.oldest_uid
                            ELSE MIN(sync_state.oldest_uid, excluded.oldest_uid)
                          END,
       fully_backfilled = excluded.fully_backfilled,
       last_sync_at     = excluded.last_sync_at`,
  ).run(
    s.accountId,
    s.mailbox,
    s.uidValidity,
    s.highestUid,
    s.oldestUid,
    s.fullyBackfilled ? 1 : 0,
    Date.now(),
  );
}

/** Run a function inside a single write transaction. */
export function transaction<T>(fn: () => T): T {
  return db.transaction(fn)();
}

// ── Admin dashboard (operator-only aggregates + maintenance) ────────────────

export interface AdminOverview {
  totalUsers: number;
  active: number;
  pending: number;
  suspended: number;
  // Real, live server-side facts (the server holds no mail — so no mail counts).
  avatarCount: number; // public domain logos cached
  avatarBytes: number;
  dbBytes: number;
}

/** System-wide counters for the admin Overview tab. All real & live: the server
 *  holds no mail, so there are deliberately no message/contact/attachment counts
 *  (they would always be 0). */
export function getAdminOverview(): AdminOverview {
  const one = (sql: string): number =>
    ((db.prepare(sql).get() as { n: number } | undefined)?.n ?? 0);
  const page = db.prepare(`PRAGMA page_count`).get() as { page_count: number };
  const size = db.prepare(`PRAGMA page_size`).get() as { page_size: number };
  return {
    totalUsers: one(`SELECT COUNT(*) n FROM accounts`),
    active: one(`SELECT COUNT(*) n FROM accounts WHERE status = 'active'`),
    pending: one(`SELECT COUNT(*) n FROM accounts WHERE status = 'pending'`),
    suspended: one(`SELECT COUNT(*) n FROM accounts WHERE status = 'suspended'`),
    avatarCount: one(`SELECT COUNT(*) n FROM avatar_cache`),
    avatarBytes: one(`SELECT COALESCE(SUM(LENGTH(data)), 0) n FROM avatar_cache`),
    dbBytes: (page?.page_count ?? 0) * (size?.page_size ?? 0),
  };
}

/** Per-account row with cached-data counts, for the Users + Storage tabs. */
export interface AccountStatsRow {
  id: string;
  email: string;
  status: string;
  created_at: number;
  last_sync_at: number | null;
}

/** Per-account rows for the admin Users/Activity tabs. Just the durable account
 *  facts — there is no mail on the server, so no per-account mail counts. */
export function listAccountStats(): AccountStatsRow[] {
  return db
    .prepare(
      `SELECT a.id, a.email, a.status, a.created_at, a.last_sync_at
         FROM accounts a
        ORDER BY a.created_at DESC`,
    )
    .all() as AccountStatsRow[];
}

/** Wipe one account's cached mail (messages/threads/contacts/state/sync), keeping
 *  the account itself so it simply re-syncs from scratch on next sync. */
export function clearAccountCache(accountId: string): void {
  db.transaction(() => {
    // No mail tables on the server disk → nothing cached to clear there; just
    // reset the sync marker. (When run against a :memory:/full DB the tables
    // exist and are wiped as before.)
    if (tableExists("contacts")) {
      // contacts cascade to threads/messages/contact_state/attachments; the rest
      // are cleared explicitly so a full re-sync starts clean.
      db.prepare(`DELETE FROM contacts WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM threads WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM drafts WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM sync_state WHERE account_id = ?`).run(accountId);
    }
    db.prepare(`UPDATE accounts SET last_sync_at = NULL WHERE id = ?`).run(accountId);
  })();
}

/**
 * User-initiated "fresh start" wipe of an account's own data — like
 * clearAccountCache, but ALSO drops the "delete for me" tombstones so a MAXIMAL
 * reset brings even previously-hidden mail back on the next sync. Crucially it
 * KEEPS the account row itself (and thus the session, approval status, and stored
 * credentials), so the user stays signed in. Prefs are reset separately by the
 * caller. In zero-state the real mailbox + the browser store are the source of
 * truth; this only clears whatever the server still holds for the account.
 */
export function wipeAccountData(accountId: string): void {
  db.transaction(() => {
    // The server disk holds no mail (only the durable account/avatar tables), so
    // guard the mail deletes; the real reset happens in the browser's OPFS store.
    if (tableExists("contacts")) {
      db.prepare(`DELETE FROM contacts WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM threads WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM drafts WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM sync_state WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM deleted_messages WHERE account_id = ?`).run(accountId);
    }
    // Reset BOTH cursors and the onboarding gate: clearing started_at lands the user
    // back on the exact clean "start" screen a brand-new account sees, so a "fresh
    // start" never immediately re-streams mail — it waits for an explicit restart.
    db.prepare(`UPDATE accounts SET last_sync_at = NULL, started_at = NULL WHERE id = ?`).run(
      accountId,
    );
  })();
}

/** Mark the account as "started" — the user pressed the invite on the empty Chats
 *  screen. Set once (only when still NULL) so the original start time is preserved
 *  across reloads; a later wipe is what resets it back to NULL. */
export function markAccountStarted(id: string, now: number = Date.now()): void {
  db.prepare(
    `UPDATE accounts SET started_at = ? WHERE id = ? AND started_at IS NULL`,
  ).run(now, id);
}

/** Bytes the server physically holds for ONE account AT REST — the honest "how
 *  little we keep" number shown on the clean start screen. In zero-state the mail
 *  lives in the browser, so this is JUST the durable account row (login + synced
 *  prefs). No avatar is counted: the server stores no personal photo (contact
 *  photos live only in the browser; the server's avatar_cache holds public domain
 *  logos that belong to no single account). */
export function getAccountFootprint(account: AccountRow): number {
  // Approximate the durable account row by the byte length of the values we store
  // (the encrypted password placeholder, host/port, name, prefs JSON, timestamps).
  const durable =
    Buffer.byteLength(
      JSON.stringify({
        id: account.id,
        email: account.email,
        display_name: account.display_name,
        imap_host: account.imap_host,
        imap_port: account.imap_port,
        app_password_enc: account.app_password_enc,
        auth_type: account.auth_type,
        status: account.status,
        created_at: account.created_at,
        last_sync_at: account.last_sync_at,
        started_at: account.started_at,
        prefs_json: account.prefs_json,
      }),
      "utf8",
    );
  return durable;
}

/** Permanently delete every suspended account (and its data). Returns the count. */
export function purgeSuspendedAccounts(): number {
  const res = db.prepare(`DELETE FROM accounts WHERE status = 'suspended'`).run();
  return res.changes;
}

/** Compact the database file, reclaiming freed pages. Cannot run in a transaction. */
export function vacuumDb(): void {
  db.exec(`VACUUM`);
}

// ── Server data inventory (admin "everything the server holds" view) ─────────

export interface TableInfo {
  name: string;
  rows: number;
  bytes: number; // on-disk size via dbstat, or 0 when the vtab isn't available
  columns: number; // number of columns (schema shape)
  durable: boolean; // true for the two tables the server persists at rest
}

export interface ServerInventory {
  tables: TableInfo[];
  avatar: {
    total: number;
    bytes: number;
    bySource: { source: string; count: number }[];
    newest: number | null; // most recent fetched_at (cache freshness)
    oldest: number | null;
  };
  db: {
    pageCount: number;
    pageSize: number;
    bytes: number;
    walBytes: number; // size of the -wal file on disk right now (live)
    freePages: number;
    journalMode: string;
  };
}

// The only two tables the server keeps at rest (see schema.ts) — everything else
// that might appear (in a :memory: relay context) is mail and NOT durable.
const DURABLE_TABLE_NAMES = new Set(["accounts", "avatar_cache"]);

/** A full, honest inventory of what physically lives in the server DB: every
 *  table with its row count + on-disk size, the avatar-cache breakdown, and the
 *  file's page stats. On the server disk this is just accounts + avatar_cache —
 *  which is the point worth showing. */
export function getServerInventory(): ServerInventory {
  const tableNames = (
    db
      .prepare(
        `SELECT name FROM sqlite_master
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name`,
      )
      .all() as { name: string }[]
  ).map((r) => r.name);

  // Per-table byte sizes via the dbstat virtual table (compiled into
  // better-sqlite3). Guarded so a build lacking the vtab degrades to 0 sizes
  // rather than throwing.
  const sizes: Record<string, number> = {};
  try {
    const rows = db
      .prepare(`SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name`)
      .all() as { name: string; bytes: number | null }[];
    for (const r of rows) sizes[r.name] = r.bytes ?? 0;
  } catch {
    /* dbstat unavailable — sizes stay 0, row counts still shown */
  }

  const tables: TableInfo[] = tableNames.map((name) => ({
    name,
    rows:
      (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number } | undefined)?.n ??
      0,
    bytes: sizes[name] ?? 0,
    columns: (db.prepare(`PRAGMA table_info("${name}")`).all() as unknown[]).length,
    durable: DURABLE_TABLE_NAMES.has(name),
  }));

  const one = (sql: string): number =>
    (db.prepare(sql).get() as { n: number } | undefined)?.n ?? 0;
  const span = db
    .prepare(`SELECT MAX(fetched_at) AS newest, MIN(fetched_at) AS oldest FROM avatar_cache`)
    .get() as { newest: number | null; oldest: number | null };
  const avatar = {
    total: one(`SELECT COUNT(*) AS n FROM avatar_cache`),
    bytes: one(`SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM avatar_cache`),
    bySource: db
      .prepare(
        `SELECT source, COUNT(*) AS count FROM avatar_cache GROUP BY source ORDER BY count DESC`,
      )
      .all() as { source: string; count: number }[],
    newest: span?.newest ?? null,
    oldest: span?.oldest ?? null,
  };

  const pageCount = (db.prepare(`PRAGMA page_count`).get() as { page_count: number }).page_count ?? 0;
  const pageSize = (db.prepare(`PRAGMA page_size`).get() as { page_size: number }).page_size ?? 0;
  const freePages =
    (db.prepare(`PRAGMA freelist_count`).get() as { freelist_count: number }).freelist_count ?? 0;
  const journalMode =
    (db.prepare(`PRAGMA journal_mode`).get() as { journal_mode: string }).journal_mode ?? "";
  // Live size of the write-ahead log file on disk (grows between checkpoints).
  let walBytes = 0;
  try {
    walBytes = statSync(`${env.databasePath}-wal`).size;
  } catch {
    /* no -wal file (not in WAL mode, or freshly checkpointed) */
  }

  return {
    tables,
    avatar,
    db: { pageCount, pageSize, bytes: pageCount * pageSize, walBytes, freePages, journalMode },
  };
}
