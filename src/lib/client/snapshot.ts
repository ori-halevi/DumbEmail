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
import type { ContactDTO, GroupThreadDTO, MessageDTO, ThreadDTO } from "@/lib/api/dto";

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

function writeBundle(account: string, bundle: InboxBundle): void {
  try {
    localStorage.setItem(key(account), JSON.stringify(bundle));
  } catch {
    /* private mode / quota — skip; the app still works, just not instant/offline */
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
  b.contacts = contacts.slice(0, TOP_N);
  b.groups = groups.slice(0, TOP_N);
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

export function getMessages(
  account: string,
  threadId: string,
): (ThreadHead & { messages: MessageDTO[] }) | null {
  const b = readBundle(account);
  const messages = b.messagesByThread[threadId];
  const meta = b.threadMeta[threadId];
  if (!messages || !meta) return null;
  return { ...meta, messages };
}

// Drop every snapshot (all accounts) AND the cached page shells. Called on logout
// so a shared device doesn't keep one user's contact names/snippets in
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
