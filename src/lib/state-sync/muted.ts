// What the background watcher must not wake the user for.
//
// Mute lives in the 🟡 local layer, which until now existed only in the
// browser's own store — somewhere the watcher cannot see. So muting a noisy
// group silenced it in the list and it still buzzed the phone at 3am, which is
// the one failure that makes a person distrust the setting entirely.
//
// The fix is not a new channel: the layer already travels through a folder in
// the user's mailbox, and the watcher already has IMAP credentials. It reads the
// same folder the user's other devices read. It is another device, in exactly
// the sense the layer was designed around.
import type { ImapFlow } from "imapflow";
import { contactKey, mergeOps } from "./model";
import { threadKeyCandidates } from "../native/mail-locator";
import { readStateSince } from "./folder";
import type { NewMail } from "../native/new-mail";

/**
 * Re-read at most this often.
 *
 * Muting is rare and not urgent: a few minutes between muting something on
 * another device and this one honouring it is unnoticeable, while re-reading on
 * every four-minute poll would be a mailbox switch and a round trip, for ever,
 * to learn nothing.
 */
const CACHE_MS = 10 * 60_000;

interface Cached {
  keys: Set<string>;
  at: number;
}

const byMailbox = new Map<string, Cached>();

/**
 * The keys the user has muted, for one mailbox.
 *
 * Returns an EMPTY SET on any failure, deliberately. The alternative — treating
 * an unreadable folder as "mute everything" — would silently stop all
 * notifications, which is far worse than briefly notifying about something
 * muted. Failing towards telling the user is the right direction here.
 */
export async function loadMutedKeys(client: ImapFlow, mailbox: string): Promise<Set<string>> {
  const hit = byMailbox.get(mailbox);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.keys;

  try {
    // From the beginning: this needs the merged state of the whole layer, not
    // the part that changed since some cursor. It is a small folder, and this
    // runs at most once every ten minutes.
    const read = await readStateSince(client, 0);
    const view = mergeOps(read.ops);
    const keys = new Set<string>();
    for (const [key, fields] of view) {
      if (fields.get("muted") === true || fields.get("muted") === 1) keys.add(key);
    }
    byMailbox.set(mailbox, { keys, at: Date.now() });
    return keys;
  } catch {
    const keys = new Set<string>();
    byMailbox.set(mailbox, { keys, at: Date.now() });
    return keys;
  }
}

/**
 * Is this message one the user has asked not to be told about?
 *
 * Checks BOTH the conversation and the correspondent, because the app offers
 * mute at both levels and a person who muted a noisy sender does not expect to
 * be woken by a new thread from them.
 *
 * Only `muted`. Archiving hides a conversation from the list, which is a
 * statement about the list and not about being interrupted — and silencing
 * archived mail would quietly make archive mean something the user never asked
 * it to mean.
 */
export function isMutedMail(muted: ReadonlySet<string>, mail: NewMail): boolean {
  if (muted.size === 0) return false;
  if (mail.from && muted.has(contactKey(mail.from))) return true;
  return threadKeyCandidates({
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    reference: mail.reference,
    from: mail.from,
    subject: mail.subject,
  }).some((k: string) => muted.has(`thread:${k}`));
}

/** Drop what the user has muted. The watermark still advances past it — a muted
 *  message is deliberately skipped, like one already read, not deferred. */
export function dropMuted(muted: ReadonlySet<string>, messages: NewMail[]): NewMail[] {
  if (muted.size === 0) return messages;
  return messages.filter((m) => !isMutedMail(muted, m));
}

/** Forget the cache for a mailbox — used when the user signs out of it. */
export function forgetMuted(mailbox: string): void {
  byMailbox.delete(mailbox);
}
