// Perceived-performance + offline snapshots. One small per-account bundle in
// localStorage holds a navigable slice of the inbox so the app:
//   • paints instantly on a return visit (before the network answers), and
//   • stays usable on a weak/dropped connection — the user can still browse the
//     top chats, their topic lists, and the preloaded first thread of each,
//     reading whatever was saved instead of hitting a dead "no internet" wall.
//
// Deliberately bounded (the top few chats + a handful of threads) so storage
// stays small. Everything is best-effort: any storage error (private mode,
// quota, SSR where `localStorage` is undefined) degrades silently to "nothing
// cached", and the app falls back to a normal network load.
import type { ContactDTO, GroupThreadDTO, MessageDTO, SessionAccountDTO, ThreadDTO } from "@/lib/api/dto";

// How many top chats we keep instant + offline-navigable.
const TOP_N = 5;
// Cap a thread's cached bubbles (the most recent ones — where the chat opens).
const MAX_MESSAGES = 60;
// Cap how many distinct threads / contacts we retain, so opening many over time
// can't grow the bundle without bound (oldest entries are evicted, LRU-style).
const MAX_THREADS = 24;
const MAX_CONTACTS = 16;
// Bump to invalidate every older bundle shape at once.
const VERSION = 2;

export interface ThreadHead {
  thread: ThreadDTO;
  contact: ContactDTO | null;
}

export interface InboxBundle {
  contacts: ContactDTO[]; // top N (the offline-navigable inbox)
  groups: GroupThreadDTO[]; // top N
  threadsByContact: Record<string, { contact: ContactDTO; threads: ThreadDTO[] }>; // topic list
  threadMeta: Record<string, ThreadHead>; // header (thread + contact) per thread
  messagesByThread: Record<string, MessageDTO[]>; // preloaded bubbles per thread
}

function emptyBundle(): InboxBundle {
  return { contacts: [], groups: [], threadsByContact: {}, threadMeta: {}, messagesByThread: {} };
}

function key(account: string): string {
  return `snap:${VERSION}:${account.toLowerCase()}`;
}

export function readBundle(account: string): InboxBundle {
  try {
    const raw = localStorage.getItem(key(account));
    if (!raw) return emptyBundle();
    // Spread over a fresh empty bundle so a partial/older blob still has every field.
    return { ...emptyBundle(), ...(JSON.parse(raw) as Partial<InboxBundle>) };
  } catch {
    return emptyBundle();
  }
}

// Keep only the most-recent `k` keys of a record (entries are inserted
// most-recent-last via the delete+set pattern, so the tail is the freshest).
function keepLast<T>(rec: Record<string, T>, k: number): Record<string, T> {
  const keys = Object.keys(rec);
  const out: Record<string, T> = {};
  for (const key of keys.slice(Math.max(0, keys.length - k))) out[key] = rec[key];
  return out;
}

// A much smaller bundle for the quota-retry path: only the few most-recent
// threads, with each bubble's text clipped — enough to still paint instantly.
function shrinkBundle(b: InboxBundle): InboxBundle {
  const recent = keepLast(b.messagesByThread, 4);
  const trimmed: Record<string, MessageDTO[]> = {};
  for (const k of Object.keys(recent)) {
    trimmed[k] = recent[k].slice(-20).map((m) => ({
      ...m,
      bodyText: m.bodyText ? m.bodyText.slice(0, 2000) : m.bodyText,
      bodyHtml: null,
      quoted: null,
    }));
  }
  return {
    contacts: b.contacts,
    groups: b.groups,
    threadsByContact: keepLast(b.threadsByContact, 4),
    threadMeta: keepLast(b.threadMeta, 4),
    messagesByThread: trimmed,
  };
}

function writeBundle(account: string, bundle: InboxBundle): void {
  try {
    localStorage.setItem(key(account), JSON.stringify(bundle));
  } catch {
    // Most likely QuotaExceededError. Don't let the snapshot silently FREEZE at
    // its last good write (showing stale chats forever): shrink hard and retry
    // once so it keeps tracking the latest state, just with less history.
    try {
      localStorage.setItem(key(account), JSON.stringify(shrinkBundle(bundle)));
    } catch {
      /* private mode / still too big — skip; app falls back to a network load */
    }
  }
}

// Evict the oldest keys (insertion order) of a record down to `max`. Re-inserting
// an existing key elsewhere first (delete + set) makes it count as most-recent.
function capRecord<T>(rec: Record<string, T>, max: number): void {
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length - max; i++) delete rec[keys[i]];
}

// ── Inbox: the top N chats + groups ─────────────────────────────────────────
// "The top 5 chats are always saved, not deleted, only updated together with
// the rest" — this is overwritten in place on every reload, always holding the
// current top of the list.
export function saveInbox(
  account: string,
  contacts: ContactDTO[],
  groups: GroupThreadDTO[],
): void {
  const b = readBundle(account);
  // The snapshot is the instant *Inbox* paint, so cache the top active chats —
  // archived (out-of-Inbox) conversations belong to the Archived area, not here.
  b.contacts = contacts.filter((c) => c.inInbox).slice(0, TOP_N);
  b.groups = groups.filter((g) => g.inInbox).slice(0, TOP_N);
  writeBundle(account, b);
}

export function getInbox(account: string): { contacts: ContactDTO[]; groups: GroupThreadDTO[] } | null {
  const b = readBundle(account);
  return b.contacts.length || b.groups.length ? { contacts: b.contacts, groups: b.groups } : null;
}

// ── Threads: one contact's topic list ───────────────────────────────────────
export function saveThreads(
  account: string,
  contactId: string,
  contact: ContactDTO,
  threads: ThreadDTO[],
): void {
  const b = readBundle(account);
  delete b.threadsByContact[contactId]; // move to most-recent
  b.threadsByContact[contactId] = { contact, threads: threads.slice(0, 50) };
  capRecord(b.threadsByContact, MAX_CONTACTS);
  writeBundle(account, b);
}

export function getThreads(
  account: string,
  contactId: string,
): { contact: ContactDTO; threads: ThreadDTO[] } | null {
  const b = readBundle(account);
  return b.threadsByContact[contactId] ?? null;
}

// ── Messages: one thread's bubbles ──────────────────────────────────────────
// Stored *light*: drop the (potentially huge) HTML body and quoted remainder and
// mark each bubble bodyless — so the screen still re-fetches full rich bodies the
// instant it opens online, while the kept plain `bodyText`/snippet keeps the
// conversation readable offline. Capped to the most recent bubbles.
function lighten(messages: MessageDTO[]): MessageDTO[] {
  return messages.slice(-MAX_MESSAGES).map((m) => ({
    ...m,
    hasBody: false, // forces an online body re-fetch; offline we show bodyText/snippet
    bodyHtml: null,
    quoted: null,
  }));
}

export function saveMessages(
  account: string,
  threadId: string,
  thread: ThreadDTO,
  contact: ContactDTO | null,
  messages: MessageDTO[],
): void {
  const b = readBundle(account);
  delete b.messagesByThread[threadId]; // move to most-recent
  delete b.threadMeta[threadId];
  b.messagesByThread[threadId] = lighten(messages);
  b.threadMeta[threadId] = { thread, contact };
  capRecord(b.messagesByThread, MAX_THREADS);
  capRecord(b.threadMeta, MAX_THREADS);
  writeBundle(account, b);
}

// Guarantee the array fields the renderer dereferences (m.to/cc/attachments) are
// always arrays. Cheap insurance against a future DTO change that ships without a
// VERSION bump — a stale cached bubble then degrades instead of crashing the
// instant-paint path with "cannot read length of undefined".
function normalizeMessage(m: MessageDTO): MessageDTO {
  return {
    ...m,
    to: Array.isArray(m.to) ? m.to : [],
    cc: Array.isArray(m.cc) ? m.cc : [],
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
  };
}

export function getMessages(
  account: string,
  threadId: string,
): (ThreadHead & { messages: MessageDTO[] }) | null {
  const b = readBundle(account);
  const messages = b.messagesByThread[threadId];
  const meta = b.threadMeta[threadId];
  if (!messages || !meta) return null;
  return { ...meta, messages: messages.map(normalizeMessage) };
}

// ── Deletions: keep the snapshot in step so a reopen never flashes back what was
// just deleted (the network reconcile would replace it, but the snapshot paints
// first — so prune it directly). All best-effort, like the rest of this module.

/** Drop deleted bubbles from a thread's cached snapshot. */
export function pruneMessages(account: string, threadId: string, ids: Set<string>): void {
  const b = readBundle(account);
  const msgs = b.messagesByThread[threadId];
  if (!msgs) return;
  b.messagesByThread[threadId] = msgs.filter((m) => !ids.has(m.id));
  writeBundle(account, b);
}

/** Forget a whole thread — after deleting a topic or a group. Also unlinks it
 *  from any cached topic list and the groups list. */
export function dropThread(account: string, threadId: string): void {
  const b = readBundle(account);
  delete b.messagesByThread[threadId];
  delete b.threadMeta[threadId];
  b.groups = b.groups.filter((g) => g.threadId !== threadId);
  for (const cid of Object.keys(b.threadsByContact)) {
    const entry = b.threadsByContact[cid];
    entry.threads = entry.threads.filter((t) => t.id !== threadId);
  }
  writeBundle(account, b);
}

/** Forget a whole contact and its cached topic list — after deleting a contact. */
export function dropContact(account: string, contactId: string): void {
  const b = readBundle(account);
  b.contacts = b.contacts.filter((c) => c.id !== contactId);
  delete b.threadsByContact[contactId];
  writeBundle(account, b);
}

// ── Accounts switcher: the device's logged-in accounts ──────────────────────
// A device-level (not per-account) cache of the multi-account switcher list, so
// the profile menu paints its account rows instantly on open instead of popping
// them in after `api.me()` answers (which shifts the rows below and invites a
// mis-tap). Best-effort like the rest; refreshed in place on every menu open.
// Uses the `snap:` prefix so a full logout (clearSnapshots) drops it for free.
const ACCOUNTS_KEY = "snap:accounts:v1";

export function saveAccountsCache(accounts: SessionAccountDTO[], activeId: string | null): void {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify({ accounts, activeId }));
  } catch {
    /* storage unavailable / quota — skip; the menu seeds from props instead */
  }
}

export function readAccountsCache(): { accounts: SessionAccountDTO[]; activeId: string | null } | null {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { accounts?: SessionAccountDTO[]; activeId?: string | null };
    if (!Array.isArray(v.accounts) || !v.accounts.length) return null;
    return { accounts: v.accounts, activeId: v.activeId ?? null };
  } catch {
    return null;
  }
}

// Drop ONE account's snapshot bundle (every schema version), leaving other
// accounts' snapshots intact. For a single-account logout where another mailbox
// stays signed in — we erase the leaving account's cached contact names/snippets
// without disturbing the account that's still in use. The SW page shells (no mail
// content) are left alone here; only the fully-out path (clearSnapshots) drops them.
export function clearAccountSnapshot(account: string): void {
  try {
    const suffix = `:${account.trim().toLowerCase()}`;
    for (const k of Object.keys(localStorage)) {
      // Keys look like `snap:<version>:<email>`; the leading colon in `suffix`
      // prevents "a@b.com" from also matching a sibling "xa@b.com".
      if (k.startsWith("snap:") && k.endsWith(suffix)) localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable — nothing to clear */
  }
}

// Drop every snapshot (all accounts) AND the cached page shells. Called on a full
// logout so a shared device doesn't keep one user's contact names/snippets in
// localStorage or their account-stamped page shells in the SW cache.
export function clearSnapshots(): void {
  try {
    const prefix = "snap:";
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(prefix)) localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable — nothing to clear */
  }
  try {
    if (typeof caches !== "undefined") {
      void caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith("dumbemail")).map((k) => caches.delete(k))),
      );
    }
  } catch {
    /* Cache API unavailable — nothing to clear */
  }
}
