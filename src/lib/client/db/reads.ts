// Client-side read layer over the OPFS DB — the browser equivalent of the read
// functions in [@/lib/db/queries]. These are what let screens render straight
// from the local store instead of calling the server (the 9 "DELETE" routes in
// the zero-state plan collapse into functions like these).
//
// The SQL mirrors the server queries verbatim (standard, portable SQLite). Kept
// in sync by hand for now; a shared SQL-constants module is the eventual single
// source of truth for both sides.
"use client";

import { clientAll } from "./client-db";
import { getActiveAccountEmail } from "../active-account";

/** The OPFS account that every local read AND every sync upload must be scoped to:
 *  the mailbox the server session is authenticated as. Resolved from the recorded
 *  active email (active-account.ts), falling back to the most-recently-synced
 *  account ONLY when none is recorded (a legacy single-account store, until the
 *  first login/sync stamps the email).
 *
 *  Returns null when the active mailbox isn't in OPFS yet (a freshly added/switched
 *  account) or the store is empty. Callers treat null as "bootstrap a full sync" —
 *  and, critically, the sync must then upload NOTHING (no sibling account's cursors
 *  or stubs), or the relay would re-key them onto the active mailbox and sync it
 *  from the wrong positions, returning an empty delta (a blank account).
 *
 *  Single source of truth for currentAccountId() (local-first.ts) and the sync
 *  upload scope (sync.ts), so reads and sync can never disagree on the account. */
export async function getActiveAccountId(): Promise<string | null> {
  const email = getActiveAccountEmail();
  if (email) {
    const rows = await clientAll<{ id: string }>(
      `SELECT id FROM accounts WHERE email = ? LIMIT 1`,
      [email],
    );
    return rows[0]?.id ?? null;
  }
  const rows = await clientAll<{ id: string }>(
    `SELECT id FROM accounts ORDER BY (last_sync_at IS NULL), last_sync_at DESC LIMIT 1`,
  );
  return rows[0]?.id ?? null;
}

// Mirrors listContacts() in db/queries.ts.
const CONTACTS_BASE = `
  SELECT c.*, cs.pinned, cs.muted, cs.archived, cs.snoozed_until, cs.custom_name,
         cs.unsubscribed_at,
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
                   AND t.is_group = 0
                   AND EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = t.id)) AS thread_count,
         (SELECT d.html FROM drafts d
                  JOIN threads t ON t.id = d.thread_id
                 WHERE d.account_id = c.account_id AND t.contact_id = c.id
                 ORDER BY d.updated_at DESC LIMIT 1) AS draft_html
    FROM contacts c
    LEFT JOIN contact_state cs
      ON cs.account_id = c.account_id AND cs.contact_id = c.id
   WHERE c.account_id = ?`;
const CONTACTS_ORDER = ` ORDER BY (c.last_message_at IS NULL), c.last_message_at DESC`;

export interface ContactListRowLocal {
  id: string;
  email: string;
  name: string | null;
  last_snippet: string | null;
  last_message_at: number | null;
  unread_count: number;
  message_count: number;
  custom_name: string | null;
  pinned: number | null;
  draft_html: string | null;
  [key: string]: unknown;
}

/** All contacts for the account, recency-sorted. Optional fuzzy search across
 *  real name, address, and the user's custom alias — same as the server. */
export async function getContactsLocal(
  accountId: string,
  search?: string,
): Promise<ContactListRowLocal[]> {
  if (search && search.trim()) {
    const q = `%${search.trim().toLowerCase()}%`;
    return clientAll<ContactListRowLocal>(
      `${CONTACTS_BASE} AND (lower(c.name) LIKE ? OR c.email LIKE ? OR lower(cs.custom_name) LIKE ?)${CONTACTS_ORDER}`,
      [accountId, q, q, q],
    );
  }
  return clientAll<ContactListRowLocal>(`${CONTACTS_BASE}${CONTACTS_ORDER}`, [accountId]);
}

/** A single contact + its alias, for a chat header. Mirrors getContact().
 *
 *  Carries the mute flag and the unsubscribe signals too: the chat screen shows a
 *  channel its own footer (mute / leave) instead of a composer, and it only has
 *  this row to decide from. The extra joined/derived columns aren't `contacts`
 *  columns — relay hydration is column-aware and drops them (see insertRow). */
export async function getContactLocal(
  accountId: string,
  contactId: string,
): Promise<ContactListRowLocal | undefined> {
  const rows = await clientAll<ContactListRowLocal>(
    `SELECT c.*, cs.custom_name, cs.muted, cs.pinned, cs.archived, cs.snoozed_until,
            cs.unsubscribed_at,
            EXISTS(SELECT 1 FROM messages m
                    WHERE m.account_id = c.account_id AND m.contact_id = c.id
                      AND m.list_unsubscribe IS NOT NULL) AS has_unsubscribe
       FROM contacts c
       LEFT JOIN contact_state cs
         ON cs.account_id = c.account_id AND cs.contact_id = c.id
      WHERE c.account_id = ? AND c.id = ?`,
    [accountId, contactId],
  );
  return rows[0];
}

export interface ThreadRowLocal {
  id: string;
  contact_id: string;
  subject: string | null;
  snippet: string | null;
  last_message_at: number | null;
  message_count: number;
  unread_count: number;
  is_group: number;
  draft_html: string | null;
  [key: string]: unknown;
}

/** A contact's 1:1 conversations (topics), recency-sorted. Mirrors
 *  listThreadsByContact() — empty "ghost" threads are hidden. We gate on the ACTUAL
 *  presence of a message (EXISTS) rather than the cached `message_count`: a thread a
 *  message was re-filed away from can carry a stale non-zero count yet own no rows,
 *  and would otherwise show in the list with a badge but open empty. */
export async function getThreadsForContactLocal(
  accountId: string,
  contactId: string,
): Promise<ThreadRowLocal[]> {
  return clientAll<ThreadRowLocal>(
    `SELECT threads.*,
            (SELECT html FROM drafts d
              WHERE d.account_id = threads.account_id AND d.thread_id = threads.id) AS draft_html
       FROM threads
      WHERE account_id = ? AND contact_id = ? AND is_group = 0
        AND EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = threads.id)
      ORDER BY (last_message_at IS NULL), last_message_at DESC`,
    [accountId, contactId],
  );
}

export interface GroupThreadRowLocal {
  id: string;
  contact_id: string;
  subject: string | null;
  snippet: string | null;
  last_message_at: number | null;
  unread_count: number;
  participants_json: string | null;
  custom_name: string | null;
  muted: number | null;
  archived: number | null;
  in_inbox: number;
  draft_html?: string | null;
  [key: string]: unknown;
}

/** Group conversations (2+ others) for the Groups tab. Mirrors listGroupThreads()
 *  — joins thread_state and computes in_inbox, hides empty groups. */
export async function getGroupsLocal(accountId: string): Promise<GroupThreadRowLocal[]> {
  return clientAll<GroupThreadRowLocal>(
    `SELECT t.id, t.contact_id, t.subject, t.snippet, t.last_message_at,
            t.unread_count, t.participants_json, ts.custom_name, ts.muted, ts.archived,
            EXISTS(SELECT 1 FROM messages m
                    WHERE m.thread_id = t.id AND m.in_inbox = 1) AS in_inbox,
            (SELECT html FROM drafts d
              WHERE d.account_id = t.account_id AND d.thread_id = t.id) AS draft_html
       FROM threads t
       LEFT JOIN thread_state ts
         ON ts.account_id = t.account_id AND ts.thread_id = t.id
      WHERE t.account_id = ? AND t.is_group = 1
        AND EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = t.id)
      ORDER BY (t.last_message_at IS NULL), t.last_message_at DESC`,
    [accountId],
  );
}

export interface SharedLinkLocal {
  url: string;
  messageId: string;
  threadId: string;
  date: number;
}

// Mirrors linksFromBodies() in db/queries.ts (pure regex; dedup; bounded).
function extractLinks(
  rows: { id: string; thread_id: string; date: number; body_text: string | null }[],
  max = 150,
): SharedLinkLocal[] {
  const out: SharedLinkLocal[] = [];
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

export async function getContactLinksLocal(
  accountId: string,
  contactId: string,
): Promise<SharedLinkLocal[]> {
  const rows = await clientAll<{ id: string; thread_id: string; date: number; body_text: string | null }>(
    `SELECT id, thread_id, date, body_text FROM messages
      WHERE account_id = ? AND contact_id = ? AND body_text IS NOT NULL
      ORDER BY COALESCE(internal_date, date) DESC LIMIT 400`,
    [accountId, contactId],
  );
  return extractLinks(rows);
}

export async function getThreadLinksLocal(
  accountId: string,
  threadId: string,
): Promise<SharedLinkLocal[]> {
  const rows = await clientAll<{ id: string; thread_id: string; date: number; body_text: string | null }>(
    `SELECT id, thread_id, date, body_text FROM messages
      WHERE account_id = ? AND thread_id = ? AND body_text IS NOT NULL
      ORDER BY COALESCE(internal_date, date) DESC LIMIT 400`,
    [accountId, threadId],
  );
  return extractLinks(rows);
}

/** Group threads this contact (by email) is a participant in — "groups in common".
 *  Mirrors listGroupsInCommon(). */
export async function getGroupsInCommonLocal(
  accountId: string,
  email: string,
): Promise<GroupThreadRowLocal[]> {
  const rows = await clientAll<GroupThreadRowLocal>(
    `SELECT t.id, t.contact_id, t.subject, t.snippet, t.last_message_at, t.unread_count,
            t.participants_json, ts.custom_name, ts.muted, ts.archived
       FROM threads t
       LEFT JOIN thread_state ts ON ts.account_id = t.account_id AND ts.thread_id = t.id
      WHERE t.account_id = ? AND t.is_group = 1
      ORDER BY (t.last_message_at IS NULL), t.last_message_at DESC`,
    [accountId],
  );
  const target = email.toLowerCase();
  return rows.filter((r) => {
    try {
      const ps = JSON.parse((r.participants_json as string) || "[]");
      return Array.isArray(ps) && ps.some((p) => String(p?.address ?? "").toLowerCase() === target);
    } catch {
      return false;
    }
  });
}

export interface SearchRowLocal {
  id: string;
  thread_id: string;
  contact_id: string;
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  from_name: string | null;
  from_email: string | null;
  date: number;
  direction: string;
  [key: string]: unknown;
}

/** Full-text-ish search over the local store. Mirrors searchMessages(). */
export async function searchMessagesLocal(
  accountId: string,
  query: string,
): Promise<SearchRowLocal[]> {
  const q = `%${query.trim().toLowerCase()}%`;
  return clientAll<SearchRowLocal>(
    `SELECT id, thread_id, contact_id, subject, snippet, body_text, from_name, from_email, date, direction
       FROM messages
      WHERE account_id = ?
        AND (lower(subject) LIKE ? OR lower(snippet) LIKE ? OR lower(body_text) LIKE ?
          OR lower(from_name) LIKE ? OR lower(from_email) LIKE ?)
      ORDER BY COALESCE(internal_date, date) DESC LIMIT 40`,
    [accountId, q, q, q, q, q],
  );
}

/** Starred (\Flagged) messages, newest first. Mirrors listFlaggedMessages(). */
export async function listFlaggedLocal(accountId: string): Promise<SearchRowLocal[]> {
  return clientAll<SearchRowLocal>(
    `SELECT id, thread_id, contact_id, subject, snippet, body_text, from_name, from_email, date, direction
       FROM messages
      WHERE account_id = ? AND flagged = 1
      ORDER BY COALESCE(internal_date, date) DESC LIMIT 100`,
    [accountId],
  );
}

/** A single thread row (all columns) — for shipping to the relay-thread endpoint. */
export async function getThreadRowLocal(
  accountId: string,
  threadId: string,
): Promise<ThreadRowLocal | undefined> {
  const rows = await clientAll<ThreadRowLocal>(
    `SELECT * FROM threads WHERE account_id = ? AND id = ?`,
    [accountId, threadId],
  );
  return rows[0];
}

/** The thread's owner-local state row (custom_name/muted/archived/silent_bcc/…).
 *  Lives in a separate table from `threads`, so it must be shipped to the relay
 *  alongside the thread when a relay action needs it (e.g. silent_bcc on send). */
export async function getThreadStateLocal(
  accountId: string,
  threadId: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await clientAll<Record<string, unknown>>(
    `SELECT * FROM thread_state WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  return rows[0];
}

/** The contact's owner-local state row (custom_name/pinned/muted/…) — the contact
 *  mirror of getThreadStateLocal, and shipped for the same reason: it's a separate
 *  table, and a joined custom_name on the contacts row is dropped by insertRow
 *  (not a real `contacts` column), so the relay only sees the alias if the state
 *  row itself travels. */
export async function getContactStateLocal(
  accountId: string,
  contactId: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await clientAll<Record<string, unknown>>(
    `SELECT * FROM contact_state WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  return rows[0];
}

export interface MessageRowLocal {
  id: string;
  thread_id: string;
  contact_id: string;
  from_name: string | null;
  from_email: string | null;
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  body_html: string | null;
  date: number;
  direction: string;
  seen: number;
  flagged: number;
  [key: string]: unknown;
}

/** All messages in a thread, oldest-first (chat order). Mirrors getThreadMessages(). */
export async function getMessagesForThreadLocal(
  accountId: string,
  threadId: string,
): Promise<MessageRowLocal[]> {
  return clientAll<MessageRowLocal>(
    `SELECT * FROM messages
      WHERE account_id = ? AND thread_id = ?
      ORDER BY COALESCE(internal_date, date) ASC`,
    [accountId, threadId],
  );
}
