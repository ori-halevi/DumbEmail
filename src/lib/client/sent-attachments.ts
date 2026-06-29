"use client";

// In-memory cache of attachment bytes for messages YOU just sent — so they're
// instantly playable/downloadable in the chat the moment they appear, BEFORE the
// message's real Sent-folder UID is reconciled (which only happens on the next
// thread open, after the provider files the message — a few seconds for Gmail).
// Without it, a just-sent file shows a dead download / a ⚠ on the audio player
// until you leave and re-open the chat. Keyed by `${messageId}:${index}`.
//
// Session-lived (object URLs in a Map): a page refresh drops it, but a refresh also
// re-runs the reconcile path that fetches the bytes from the provider, so there's
// nothing to persist. The fidelity LAW is untouched — these bytes really ARE in the
// sent email; this is just a faster local copy, like caching a received attachment.

const cache = new Map<string, string>();
const keyOf = (messageId: string, index: number) => `${messageId}:${index}`;

/** Stash the bytes the user just uploaded under the sent message's id + part index. */
export function putSentAttachment(messageId: string, index: number, file: Blob): void {
  const k = keyOf(messageId, index);
  if (cache.has(k)) return; // first writer wins; don't leak a second object URL
  try {
    cache.set(k, URL.createObjectURL(file));
  } catch {
    /* createObjectURL can throw on a detached blob — just skip the cache */
  }
}

/** The cached object URL for a just-sent attachment, or null. */
export function getSentAttachment(messageId: string, index: number): string | null {
  return cache.get(keyOf(messageId, index)) ?? null;
}
