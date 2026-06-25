// Data-access layer over the SQLite cache. All reads/writes go through here.
import crypto from "node:crypto";
import { db } from "./index";
import type {
  AccountRow,
  AttachmentRow,
  AvatarCacheRow,
  ContactRow,
  ContactListRow,
  ContactStateRow,
  Direction,
  GroupThreadRow,
  MessageRow,
  SyncStateRow,
  ThreadRow,
  ThreadStateRow,
} from "./types";
import { avatarColor, normalizeEmail } from "../utils";

const uuid = () => crypto.randomUUID();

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

/** All accounts, newest first — for the admin approval panel. */
export function listAccounts(): AccountRow[] {
  return db
    .prepare(`SELECT * FROM accounts ORDER BY created_at DESC`)
    .all() as AccountRow[];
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

export function listContacts(accountId: string, search?: string): ContactListRow[] {
  // Join each contact with its local state so the main list can pin/mute/snooze/
  // archive without a second round-trip. Ordering (pin-first, snooze/archive
  // visibility) is applied client-side over this recency-sorted set.
  const base = `
    SELECT c.*, cs.pinned, cs.muted, cs.archived, cs.snoozed_until, cs.custom_name,
           EXISTS(SELECT 1 FROM messages m
                   WHERE m.account_id = c.account_id AND m.contact_id = c.id
                     AND m.list_unsubscribe IS NOT NULL) AS has_unsubscribe,
           EXISTS(SELECT 1 FROM threads t
                   WHERE t.account_id = c.account_id AND t.contact_id = c.id
                     AND t.is_group = 0) AS has_direct,
           EXISTS(SELECT 1 FROM messages m
                    JOIN threads t ON t.id = m.thread_id
                   WHERE m.account_id = c.account_id AND m.contact_id = c.id
                     AND t.is_group = 0 AND m.in_inbox = 1) AS in_inbox,
           (SELECT COUNT(*) FROM threads t
                   WHERE t.account_id = c.account_id AND t.contact_id = c.id
                     AND t.is_group = 0 AND t.message_count > 0) AS thread_count
      FROM contacts c
      LEFT JOIN contact_state cs
        ON cs.account_id = c.account_id AND cs.contact_id = c.id
     WHERE c.account_id = ?`;
  const order = ` ORDER BY (c.last_message_at IS NULL), c.last_message_at DESC`;
  if (search && search.trim()) {
    const q = `%${search.trim().toLowerCase()}%`;
    // Match the real name, the address, OR the user's custom alias — so a renamed
    // contact is found by either, and the original is never lost to search.
    return db
      .prepare(
        `${base} AND (lower(c.name) LIKE ? OR c.email LIKE ? OR lower(cs.custom_name) LIKE ?)${order}`,
      )
      .all(accountId, q, q, q) as ContactListRow[];
  }
  return db.prepare(`${base}${order}`).all(accountId) as ContactListRow[];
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

/** Store a resolved photo, or a negative (`source='none'`, data null). */
export function putAvatar(
  email: string,
  source: string,
  contentType: string | null,
  data: Buffer | null,
): void {
  db.prepare(
    `INSERT INTO avatar_cache (email, source, content_type, data, fetched_at)
       VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       source = excluded.source,
       content_type = excluded.content_type,
       data = excluded.data,
       fetched_at = excluded.fetched_at`,
  ).run(normalizeEmail(email), source, contentType, data, Date.now());
}

export interface MediaRow {
  message_id: string;
  idx: number;
  filename: string | null;
  content_type: string | null;
  size: number;
  date: number;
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

/** All downloaded (non-inline) attachments shared with a contact, newest first. */
export function listContactMedia(accountId: string, contactId: string): MediaRow[] {
  return db
    .prepare(
      `SELECT a.message_id, a.idx, a.filename, a.content_type, a.size, m.date
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
        WHERE a.account_id = ? AND m.contact_id = ? AND a.inline = 0
        ORDER BY m.date DESC
        LIMIT 300`,
    )
    .all(accountId, contactId) as MediaRow[];
}

/** Shared files/images of ONE thread — scoped by thread_id (not contact_id), so a
 *  group's gallery is exactly that group's, never bled in from a member's 1:1. */
export function listThreadMedia(accountId: string, threadId: string): MediaRow[] {
  return db
    .prepare(
      `SELECT a.message_id, a.idx, a.filename, a.content_type, a.size, m.date
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
        WHERE a.account_id = ? AND m.thread_id = ? AND a.inline = 0
        ORDER BY m.date DESC
        LIMIT 300`,
    )
    .all(accountId, threadId) as MediaRow[];
}

/** The raw List-Unsubscribe of this contact's most recent message that has one. */
export function getLatestUnsubscribe(accountId: string, contactId: string): string | null {
  const row = db
    .prepare(
      `SELECT list_unsubscribe FROM messages
        WHERE account_id = ? AND contact_id = ? AND list_unsubscribe IS NOT NULL
        ORDER BY date DESC LIMIT 1`,
    )
    .get(accountId, contactId) as { list_unsubscribe: string | null } | undefined;
  return row?.list_unsubscribe ?? null;
}

// ── Contact state (app-local: pin / mute / archive / snooze) ────────────────

export function getContactState(
  accountId: string,
  contactId: string,
): ContactStateRow | undefined {
  return db
    .prepare(`SELECT * FROM contact_state WHERE account_id = ? AND contact_id = ?`)
    .get(accountId, contactId) as ContactStateRow | undefined;
}

function setContactStateFlag(
  accountId: string,
  contactId: string,
  column: "pinned" | "muted" | "archived",
  value: boolean,
): void {
  db.prepare(
    `INSERT INTO contact_state (account_id, contact_id, ${column})
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, contact_id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(accountId, contactId, value ? 1 : 0);
}

export const setContactPinned = (a: string, c: string, v: boolean) =>
  setContactStateFlag(a, c, "pinned", v);
export const setContactMuted = (a: string, c: string, v: boolean) =>
  setContactStateFlag(a, c, "muted", v);
export const setContactArchived = (a: string, c: string, v: boolean) =>
  setContactStateFlag(a, c, "archived", v);

/** Snooze a contact until `until` (epoch ms), or null to un-snooze. */
export function setContactSnoozed(
  accountId: string,
  contactId: string,
  until: number | null,
): void {
  db.prepare(
    `INSERT INTO contact_state (account_id, contact_id, snoozed_until)
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, contact_id) DO UPDATE SET snoozed_until = excluded.snoozed_until`,
  ).run(accountId, contactId, until);
}

/** Set (or clear, with null/blank) a user-chosen alias for a contact. The real
 *  header name is left untouched — this is a local-only display preference. */
export function setContactCustomName(
  accountId: string,
  contactId: string,
  name: string | null,
): void {
  const value = name?.trim() || null;
  db.prepare(
    `INSERT INTO contact_state (account_id, contact_id, custom_name)
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, contact_id) DO UPDATE SET custom_name = excluded.custom_name`,
  ).run(accountId, contactId, value);
}

// ── Threads ─────────────────────────────────────────────────────────────────

export function upsertThread(
  accountId: string,
  contactId: string,
  threadKey: string,
  subject: string | null,
): string {
  const row = db
    .prepare(
      `INSERT INTO threads (id, account_id, contact_id, thread_key, subject)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id, thread_key) DO UPDATE SET
         subject = COALESCE(threads.subject, excluded.subject)
       RETURNING id`,
    )
    .get(uuid(), accountId, contactId, threadKey, subject) as { id: string };
  return row.id;
}

/**
 * "Saved Messages" — the chat with yourself — is simply the contact whose address
 * is your own. Its notes thread naturally like any contact's (one topic per
 * subject), so this just ensures that contact exists and returns its id; the
 * client opens its topic list. Created on first use even when still empty.
 */
export function getOrCreateSelfContact(
  accountId: string,
  email: string,
  name: string | null,
): { contactId: string } {
  const contactId = upsertContact(accountId, email, name);
  // It's a conversation the user opened — keep it in Chats, never Channels/Bots.
  markContactAsPerson(contactId);
  return { contactId };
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

/** Group threads (2+ other participants) for the Groups tab, newest first. */
export function listGroupThreads(accountId: string): GroupThreadRow[] {
  return db
    .prepare(
      `SELECT t.id, t.contact_id, t.subject, t.snippet, t.last_message_at,
              t.unread_count, t.participants_json, ts.custom_name, ts.muted, ts.archived,
              EXISTS(SELECT 1 FROM messages m
                      WHERE m.thread_id = t.id AND m.in_inbox = 1) AS in_inbox
         FROM threads t
         LEFT JOIN thread_state ts
           ON ts.account_id = t.account_id AND ts.thread_id = t.id
        WHERE t.account_id = ? AND t.is_group = 1 AND t.message_count > 0
        ORDER BY (t.last_message_at IS NULL), t.last_message_at DESC`,
    )
    .all(accountId) as GroupThreadRow[];
}

/** Group threads (2+ others) this contact is a participant in — "groups in common". */
export function listGroupsInCommon(accountId: string, email: string): GroupThreadRow[] {
  const target = email.toLowerCase();
  const rows = db
    .prepare(
      `SELECT t.id, t.contact_id, t.subject, t.snippet, t.last_message_at,
              t.unread_count, t.participants_json, ts.custom_name, ts.muted, ts.archived
         FROM threads t
         LEFT JOIN thread_state ts
           ON ts.account_id = t.account_id AND ts.thread_id = t.id
        WHERE t.account_id = ? AND t.is_group = 1
        ORDER BY (t.last_message_at IS NULL), t.last_message_at DESC`,
    )
    .all(accountId) as GroupThreadRow[];
  return rows.filter((r) => {
    if (!r.participants_json) return false;
    try {
      const arr = JSON.parse(r.participants_json) as { address?: string | null }[];
      return (
        Array.isArray(arr) &&
        arr.some((p) => (p.address ?? "").toLowerCase() === target)
      );
    } catch {
      return false;
    }
  });
}

export interface SharedLinkRow {
  url: string;
  messageId: string;
  threadId: string;
  date: number;
}

interface BodyRow {
  id: string;
  thread_id: string;
  date: number;
  body_text: string | null;
}

/** Extract unique http(s) URLs from message bodies, newest-first, deduped. Scans
 *  visible plain-text only, to avoid HTML tracking/asset noise. */
function linksFromBodies(rows: BodyRow[], max: number): SharedLinkRow[] {
  const out: SharedLinkRow[] = [];
  const seen = new Set<string>();
  const re = /https?:\/\/[^\s<>"'`)\]]+/gi;
  for (const m of rows) {
    const matches = m.body_text?.match(re);
    if (!matches) continue;
    for (const raw of matches) {
      const url = raw.replace(/[.,;:!?)\]]+$/, "");
      if (url.length < 8 || url.length > 2048) continue;
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ url, messageId: m.id, threadId: m.thread_id, date: m.date });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** URLs the contact shared (or we shared with them), newest first, de-duplicated. */
export function listContactLinks(
  accountId: string,
  contactId: string,
  max = 150,
): SharedLinkRow[] {
  const rows = db
    .prepare(
      `SELECT id, thread_id, date, body_text
         FROM messages
        WHERE account_id = ? AND contact_id = ? AND body_text IS NOT NULL
        ORDER BY date DESC
        LIMIT 400`,
    )
    .all(accountId, contactId) as BodyRow[];
  return linksFromBodies(rows, max);
}

/** URLs shared in ONE thread — scoped by thread_id, for the group profile. */
export function listThreadLinks(
  accountId: string,
  threadId: string,
  max = 150,
): SharedLinkRow[] {
  const rows = db
    .prepare(
      `SELECT id, thread_id, date, body_text
         FROM messages
        WHERE account_id = ? AND thread_id = ? AND body_text IS NOT NULL
        ORDER BY date DESC
        LIMIT 400`,
    )
    .all(accountId, threadId) as BodyRow[];
  return linksFromBodies(rows, max);
}

// ── Thread state (app-local: pin / mute / archive / snooze) ─────────────────

export function getThreadState(
  accountId: string,
  threadId: string,
): ThreadStateRow | undefined {
  return db
    .prepare(`SELECT * FROM thread_state WHERE account_id = ? AND thread_id = ?`)
    .get(accountId, threadId) as ThreadStateRow | undefined;
}

/** Upsert one boolean field (pinned/muted/archived) of a thread's local state. */
function setThreadFlag(
  accountId: string,
  threadId: string,
  column: "pinned" | "muted" | "archived",
  value: boolean,
): void {
  db.prepare(
    `INSERT INTO thread_state (account_id, thread_id, ${column})
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(accountId, threadId, value ? 1 : 0);
}

export const setThreadPinned = (a: string, t: string, v: boolean) =>
  setThreadFlag(a, t, "pinned", v);
export const setThreadMuted = (a: string, t: string, v: boolean) =>
  setThreadFlag(a, t, "muted", v);
export const setThreadArchived = (a: string, t: string, v: boolean) =>
  setThreadFlag(a, t, "archived", v);

/** Snooze a thread until `until` (epoch ms), or pass null to un-snooze. */
export function setThreadSnoozed(
  accountId: string,
  threadId: string,
  until: number | null,
): void {
  db.prepare(
    `INSERT INTO thread_state (account_id, thread_id, snoozed_until)
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET snoozed_until = excluded.snoozed_until`,
  ).run(accountId, threadId, until);
}

/** Set (or clear, with null/blank) a user-chosen alias for a conversation/group.
 *  The real email subject is left untouched — this is a local display preference. */
export function setThreadCustomName(
  accountId: string,
  threadId: string,
  name: string | null,
): void {
  const value = name?.trim() || null;
  db.prepare(
    `INSERT INTO thread_state (account_id, thread_id, custom_name)
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET custom_name = excluded.custom_name`,
  ).run(accountId, threadId, value);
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

/** Replace the thread's silent-member list (pass [] to clear). Local-only —
 *  nothing is sent until the next message rides these along as Bcc. */
export function setThreadSilentBcc(
  accountId: string,
  threadId: string,
  members: SilentMember[],
): void {
  const value = members.length ? JSON.stringify(members) : null;
  db.prepare(
    `INSERT INTO thread_state (account_id, thread_id, silent_bcc)
       VALUES (?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET silent_bcc = excluded.silent_bcc`,
  ).run(accountId, threadId, value);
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
  direction: Direction;
  snippet: string | null;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  attachmentsJson: string | null;
  listUnsubscribe: string | null;
  listId: string | null;
  authResults: string | null;
  gmThrid: string | null;
  gmLabels: string | null;
  // Whether this message is currently in the Inbox (Gmail: has the \Inbox label;
  // others: lives in the INBOX mailbox). Drives the Inbox-vs-Archived split.
  inInbox: boolean;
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
         date, direction, snippet, has_body, seen, flagged, has_attachments, attachments_json,
         list_unsubscribe, list_id, auth_results, gm_thrid, gm_labels, in_inbox)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      m.direction,
      m.snippet,
      m.seen ? 1 : 0,
      m.flagged ? 1 : 0,
      m.hasAttachments ? 1 : 0,
      m.attachmentsJson,
      m.listUnsubscribe,
      m.listId,
      m.authResults,
      m.gmThrid,
      m.gmLabels,
      m.inInbox ? 1 : 0,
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
}): MessageRow {
  const id = uuid();
  db.prepare(
    `INSERT OR IGNORE INTO messages
       (id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id,
        in_reply_to, refs, from_email, from_name, to_json, cc_json, subject,
        date, direction, snippet, body_text, body_html, has_body, seen, flagged,
        has_attachments, attachments_json, bcc_json, send_state)
     VALUES (?, ?, ?, ?, 'Sent', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'out', ?, ?, ?, 1, 1, 0, ?, ?, ?, 'sent')`,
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
    m.snippet,
    m.bodyText,
    m.bodyHtml,
    m.hasAttachments ? 1 : 0,
    m.attachmentsJson,
    m.bccJson,
  );
  return (db
    .prepare(`SELECT * FROM messages WHERE account_id = ? AND message_id = ?`)
    .get(m.accountId, m.messageId)) as MessageRow;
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
        ORDER BY date ASC`,
    )
    .all(accountId, threadId) as MessageRow[];
}

export function getMessage(accountId: string, messageId: string): MessageRow | undefined {
  return db
    .prepare(`SELECT * FROM messages WHERE account_id = ? AND id = ?`)
    .get(accountId, messageId) as MessageRow | undefined;
}

export interface MessageSearchRow {
  id: string;
  thread_id: string;
  contact_id: string;
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  from_name: string | null;
  from_email: string | null;
  date: number;
  direction: Direction;
}

/** Full-text-ish search across a mailbox: subject, body, snippet and sender. */
export function searchMessages(
  accountId: string,
  query: string,
  limit = 40,
): MessageSearchRow[] {
  const q = `%${query.trim().toLowerCase()}%`;
  return db
    .prepare(
      `SELECT id, thread_id, contact_id, subject, snippet, body_text,
              from_name, from_email, date, direction
         FROM messages
        WHERE account_id = ?
          AND (lower(subject)    LIKE ?
            OR lower(snippet)    LIKE ?
            OR lower(body_text)  LIKE ?
            OR lower(from_name)  LIKE ?
            OR lower(from_email) LIKE ?)
        ORDER BY date DESC
        LIMIT ?`,
    )
    .all(accountId, q, q, q, q, q, limit) as MessageSearchRow[];
}

/** All starred/flagged messages — the "saved messages" collection, newest first. */
export function listFlaggedMessages(accountId: string, limit = 100): MessageSearchRow[] {
  return db
    .prepare(
      `SELECT id, thread_id, contact_id, subject, snippet, body_text,
              from_name, from_email, date, direction
         FROM messages
        WHERE account_id = ? AND flagged = 1
        ORDER BY date DESC
        LIMIT ?`,
    )
    .all(accountId, limit) as MessageSearchRow[];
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
           attachments_json = ?, has_attachments = ?, calendar_json = ?
     WHERE id = ?`,
  ).run(bodyText, bodyHtml, snippet, attachmentsJson, hasAttachments ? 1 : 0, calendarJson, id);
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
  const rows = db
    .prepare(
      `SELECT DISTINCT lower(from_email) AS e FROM messages
        WHERE account_id = ? AND direction = 'out' AND from_email IS NOT NULL`,
    )
    .all(accountId) as { e: string }[];
  const set = new Set<string>();
  if (acct) set.add(acct.toLowerCase());
  for (const r of rows) if (r.e) set.add(r.e);
  return [...set];
}

// ── Drafts (per-thread unsent composer HTML) ────────────────────────────────

export function getDraft(accountId: string, threadId: string): string | null {
  const r = db
    .prepare(`SELECT html FROM drafts WHERE account_id = ? AND thread_id = ?`)
    .get(accountId, threadId) as { html: string } | undefined;
  return r?.html ?? null;
}

export function saveDraft(accountId: string, threadId: string, html: string): void {
  db.prepare(
    `INSERT INTO drafts (account_id, thread_id, html, updated_at)
       VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET
       html = excluded.html, updated_at = excluded.updated_at`,
  ).run(accountId, threadId, html, Date.now());
}

export function deleteDraft(accountId: string, threadId: string): void {
  db.prepare(`DELETE FROM drafts WHERE account_id = ? AND thread_id = ?`).run(
    accountId,
    threadId,
  );
}

/** Record our RSVP to an invite (after the REPLY is sent). */
export function setMessageRsvp(accountId: string, messageId: string, status: string): boolean {
  const res = db
    .prepare(`UPDATE messages SET rsvp_status = ? WHERE account_id = ? AND id = ?`)
    .run(status, accountId, messageId);
  return res.changes > 0;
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

/** Messages in a thread that still lack a full body (for lazy fetch). */
export function getMessagesMissingBody(accountId: string, threadId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT * FROM messages
        WHERE account_id = ? AND thread_id = ? AND has_body = 0
        ORDER BY date ASC`,
    )
    .all(accountId, threadId) as MessageRow[];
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
        ORDER BY date DESC LIMIT 1`,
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
        ORDER BY m.date DESC LIMIT 1`,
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
    `UPDATE threads SET
       message_count   = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id),
       unread_count    = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND seen = 0),
       last_message_at = (SELECT MAX(date) FROM messages WHERE thread_id = threads.id),
       snippet         = (SELECT COALESCE(NULLIF(snippet, ''), subject) FROM messages WHERE thread_id = threads.id ORDER BY date DESC LIMIT 1),
       subject         = COALESCE(subject, (SELECT subject FROM messages WHERE thread_id = threads.id ORDER BY date ASC LIMIT 1))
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
  // Scope the contact's 1:1 aggregates to its NON-group threads only. A thread
  // keeps its original owner-contact even after reply-all turns it into a group
  // (is_group=1), but the UI shows that contact only their direct threads
  // (listThreadsByContact filters is_group=0). Counting group traffic here would
  // leave the 1:1 chat row with an inflated, unclearable unread badge and a
  // snippet/last-time bled through from a group conversation.
  db.prepare(
    `UPDATE contacts SET
       message_count   = (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
                            WHERE m.contact_id = contacts.id AND t.is_group = 0),
       unread_count    = (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
                            WHERE m.contact_id = contacts.id AND t.is_group = 0 AND m.seen = 0),
       last_message_at = (SELECT MAX(m.date) FROM messages m JOIN threads t ON t.id = m.thread_id
                            WHERE m.contact_id = contacts.id AND t.is_group = 0),
       last_snippet    = (SELECT COALESCE(NULLIF(m.snippet, ''), m.subject) FROM messages m
                            JOIN threads t ON t.id = m.thread_id
                            WHERE m.contact_id = contacts.id AND t.is_group = 0
                            ORDER BY m.date DESC LIMIT 1)
     WHERE id = ?`,
  ).run(contactId);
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
  messages: number;
  contacts: number;
  attachments: number;
  attachmentBytes: number;
  dbBytes: number;
}

/** System-wide counters for the admin Overview tab. */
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
    messages: one(`SELECT COUNT(*) n FROM messages`),
    contacts: one(`SELECT COUNT(*) n FROM contacts`),
    attachments: one(`SELECT COUNT(*) n FROM attachments`),
    attachmentBytes: one(`SELECT COALESCE(SUM(size), 0) n FROM attachments`),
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
  messages: number;
  contacts: number;
  attachments: number;
  attachment_bytes: number;
}

export function listAccountStats(): AccountStatsRow[] {
  return db
    .prepare(
      `SELECT a.id, a.email, a.status, a.created_at, a.last_sync_at,
              (SELECT COUNT(*)            FROM messages    m  WHERE m.account_id  = a.id) AS messages,
              (SELECT COUNT(*)            FROM contacts    c  WHERE c.account_id  = a.id) AS contacts,
              (SELECT COUNT(*)            FROM attachments at WHERE at.account_id = a.id) AS attachments,
              (SELECT COALESCE(SUM(size),0) FROM attachments at WHERE at.account_id = a.id) AS attachment_bytes
         FROM accounts a
        ORDER BY a.created_at DESC`,
    )
    .all() as AccountStatsRow[];
}

/** Wipe one account's cached mail (messages/threads/contacts/state/sync), keeping
 *  the account itself so it simply re-syncs from scratch on next sync. */
export function clearAccountCache(accountId: string): void {
  db.transaction(() => {
    // contacts cascade to threads/messages/contact_state/attachments; the rest
    // are cleared explicitly so a full re-sync starts clean.
    db.prepare(`DELETE FROM contacts WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM threads WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM drafts WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM sync_state WHERE account_id = ?`).run(accountId);
    db.prepare(`UPDATE accounts SET last_sync_at = NULL WHERE id = ?`).run(accountId);
  })();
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
