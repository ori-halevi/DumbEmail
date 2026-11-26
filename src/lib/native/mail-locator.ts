// How a notification says WHICH conversation it is about.
//
// THE PROBLEM. A tapped notification should open the conversation the mail
// belongs to, and the obvious way to do that is to put `/chats/<contact>/<thread>`
// on the notification. We cannot: those ids live in the threads/contacts tables,
// and on this architecture those tables exist ONLY in the browser's OPFS store.
// The server DB is durable-tables-only and actively drops the mail tables on open
// (see lib/db/index.ts) — that is the structural privacy guarantee, not an
// oversight. The background watcher runs server-side, so it cannot know the ids.
//
// THE SHAPE OF THE ANSWER. The notification therefore carries the mail's own
// IDENTITY — the message-id chain and the sender — and the PAGE resolves it to a
// route against the store that actually has the rows. Native stays dumb, the
// client stays the only thing that knows where conversations live, and nothing
// about the privacy split has to bend.
//
// A happy side effect: this works for mail that has not been synced yet. A reply
// resolves through the existing thread's key, so the user lands in the right
// conversation even though the new message itself is not in the store.
import { normalizeEmail, normalizeSubject } from "../utils";

/**
 * Query parameter names, carried on the route the shell puts on a notification.
 *
 * KEEP IN STEP WITH MailNotifier.java, which builds the same string on the
 * Android side and cannot import this file. `scripts/zerostate-selftest.ts`
 * fails the build if the two ever drift.
 */
export const LOCATOR_PARAMS = {
  messageId: "n_mid",
  inReplyTo: "n_irt",
  reference: "n_ref",
  from: "n_from",
  subject: "n_sub",
  /** WHICH MAILBOX the mail arrived in. Carried because the background watcher
   *  and the open page can disagree: with several accounts signed in, the watcher
   *  watches one while the UI happens to be showing another, and resolving the
   *  locator against the wrong mailbox finds nothing. */
  mailbox: "n_acct",
  /** Changes every time, so navigating to "the same" locator twice still fires. */
  nonce: "n_t",
} as const;

export interface MailLocator {
  messageId?: string;
  inReplyTo?: string;
  /** references[0] — the thread root, which is what thread keys are built from. */
  reference?: string;
  from?: string;
  subject?: string;
  /** The account's own address — the mailbox this arrived in, not the sender. */
  mailbox?: string;
}

/** Pull a locator out of a URL's query string. Null when there is none. */
export function parseLocator(search: string): MailLocator | null {
  const q = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const pick = (k: string) => q.get(k)?.trim() || undefined;
  const loc: MailLocator = {
    messageId: pick(LOCATOR_PARAMS.messageId),
    inReplyTo: pick(LOCATOR_PARAMS.inReplyTo),
    reference: pick(LOCATOR_PARAMS.reference),
    from: pick(LOCATOR_PARAMS.from),
    subject: pick(LOCATOR_PARAMS.subject),
    mailbox: pick(LOCATOR_PARAMS.mailbox),
  };
  // A locator with no identity at all cannot resolve to anything, so treat it as
  // absent rather than as an empty lookup that always misses.
  const useful = loc.messageId || loc.inReplyTo || loc.reference || loc.from;
  return useful ? loc : null;
}

/**
 * Thread keys this mail could belong to, best first.
 *
 * Mirrors `threadKeyFor` in [@/lib/imap/threading] exactly — same precedence,
 * same fallback — because the keys we look up were written by it. The difference
 * is that this returns ALL the candidates instead of choosing one: we are asking
 * "is a thread for this already in the store?", and the stored thread was keyed
 * from whichever header ITS first message happened to carry.
 */
export function threadKeyCandidates(loc: MailLocator): string[] {
  const keys: string[] = [];
  const add = (mid: string | undefined) => {
    if (!mid) return;
    const k = `mid:${mid}`;
    if (!keys.includes(k)) keys.push(k);
  };
  add(loc.reference);
  add(loc.inReplyTo);
  add(loc.messageId);
  // The subject fallback, for mail that carried no message-ids at all.
  if (loc.from) {
    const subj = normalizeSubject(loc.subject);
    keys.push(`subj:${normalizeEmail(loc.from)}:${subj || "(no-subject)"}`);
  }
  return keys;
}
