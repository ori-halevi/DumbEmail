"use client";

/**
 * In-tab signal that a thread's unread state just changed locally — emitted when
 * opening a chat marks its messages read, and when a topic is explicitly marked
 * read/unread (both recompute the thread/contact `unread_count` aggregates, and
 * the counts below are always the post-recompute truth, so a mark-UNREAD raises a
 * badge through the same path a read clears it). The desktop 3-pane shell keeps
 * the topics list and the contact rail mounted ALONGSIDE the open chat, so without
 * this they'd keep painting a stale badge after you read a topic. The lists listen
 * and patch their own React state to the freshly-computed counts at once.
 *
 * Deliberately a plain window CustomEvent, NOT a cross-tab BroadcastChannel: this
 * is the SAME tab reconciling co-mounted panes. Cross-tab freshness is already the
 * job of each list's own mount re-query / snapshot reconcile.
 */

const EVENT = "dumbemail:unread-changed";

export type UnreadChange = {
  /** Contact whose topic was read (matches the URL `contactId` / ContactDTO.id). */
  contactId: string;
  /** The topic that was opened and read — its badge goes to `threadUnread`. */
  threadId: string;
  /** Authoritative recomputed counts (from the persisted `seen` flags). */
  threadUnread: number;
  contactUnread: number;
};

export function emitUnreadChanged(change: UnreadChange): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<UnreadChange>(EVENT, { detail: change }));
}

/** Subscribe to unread-changed; returns an unsubscribe for effect cleanup. */
export function onUnreadChanged(handler: (change: UnreadChange) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<UnreadChange>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
