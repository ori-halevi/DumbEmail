"use client";

// Snapshot warming: preload the *first thread* of each of the top chats so they
// open instantly on the next visit and stay readable on a weak/dropped
// connection. For a contact that means its topic list + the first topic's
// messages; a group is itself a topic, so we preload its messages directly.
//
// All reads are body-free (`bodies=0`): they pull what's already in the local
// cache without any IMAP round-trip and — crucially — without marking anything
// read. Best-effort and gentle: sequential, and any single failure just leaves
// that one entry uncached.
import { api } from "./api";
import { getMessages, saveMessages, saveThreads } from "./snapshot";
import type { ContactDTO, GroupThreadDTO, ThreadDTO } from "@/lib/api/dto";

const TOP_N = 5;
// When a contact's topic list opens, warm this many of its top topics so tapping one
// is instant. Kept small + body-free: each is a relay-thread round-trip that does NOT
// open IMAP (withBodies=false → no openThread), so it adds no provider login load.
const TOP_THREADS = 4;

// The top contacts as they appear in the inbox "all" view: real 1:1 chats in the
// Inbox (not archived) and not still snoozed. Recency-sorted from the server.
function topContacts(contacts: ContactDTO[]): ContactDTO[] {
  const now = Date.now();
  return contacts
    .filter(
      (c) => c.hasDirect && c.inInbox && !(c.snoozedUntil != null && c.snoozedUntil > now),
    )
    .slice(0, TOP_N);
}

/** Warm the top topics of a contact whose topic list just opened, so tapping any of
 *  them paints instantly from the snapshot instead of waiting on the relay round-trip.
 *  Body-free + skips already-cached topics; sequential and best-effort, so a failure
 *  (or a tripped provider breaker) just leaves that one uncached. */
export async function warmThreads(account: string, threads: ThreadDTO[]): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  for (const tThread of threads.slice(0, TOP_THREADS)) {
    if (getMessages(account, tThread.id)) continue; // already instant — don't re-fetch
    try {
      const m = await api.messages(tThread.id, false, false, false);
      saveMessages(account, tThread.id, m.thread, m.contact, m.messages);
    } catch {
      /* leave this topic uncached — opening it falls back to the local/relay paint */
    }
  }
}

export async function warmInbox(
  account: string,
  contacts: ContactDTO[],
  groups: GroupThreadDTO[],
): Promise<void> {
  // Don't bother (or trip the offline flag) when we already know we're offline.
  if (typeof navigator !== "undefined" && !navigator.onLine) return;

  // The route URLs we'll also pre-cache as offline-openable page shells.
  const pages: string[] = [];

  for (const c of topContacts(contacts)) {
    try {
      const { contact, threads } = await api.threads(c.id);
      saveThreads(account, c.id, contact, threads);
      pages.push(`/chats/${c.id}`);
      const first = threads[0];
      if (first) {
        // resolveBlobs=false: warm only snapshots the cache — resolving would do
        // IMAP fetches and stash session-only blob URLs that die before next visit.
        const m = await api.messages(first.id, false, false, false);
        saveMessages(account, first.id, m.thread, m.contact, m.messages);
        pages.push(`/chats/${c.id}/${first.id}`);
      }
    } catch {
      /* leave this contact's thread uncached — next warm retries */
    }
  }

  for (const g of groups.slice(0, TOP_N)) {
    try {
      const m = await api.messages(g.threadId, false, false, false);
      saveMessages(account, g.threadId, m.thread, m.contact, m.messages);
      pages.push(`/chats/${g.contactId}/${g.threadId}`);
    } catch {
      /* leave this group uncached */
    }
  }

  await primePages(pages);
}

// Fetch each top route's HTML once and stash it in the service-worker cache, so
// the page opens offline (from a cold start) instead of hitting the offline
// wall. The shell is mail-free — the bubbles come from the localStorage snapshot
// once it boots — so there's nothing stale to leak. Cache name is kept in sync
// with `PAGE_CACHE` in public/sw.js.
const PAGE_CACHE = "dumbemail-pages-v3";

async function primePages(urls: string[]): Promise<void> {
  if (typeof caches === "undefined" || urls.length === 0) return;
  try {
    const cache = await caches.open(PAGE_CACHE);
    await Promise.all(
      urls.map(async (u) => {
        try {
          const res = await fetch(u, { credentials: "same-origin" });
          if (res.ok) await cache.put(u, res.clone());
        } catch {
          /* offline / failed — skip; it just won't be openable cold offline */
        }
      }),
    );
  } catch {
    /* Cache API unavailable — skip */
  }
}
