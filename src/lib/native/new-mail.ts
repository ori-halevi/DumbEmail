// Turning newly-arrived mail into the little that a notification needs.
//
// Shared by both background paths — the IDLE long poll (api/native/wait-for-mail)
// and the periodic catch-up check (api/native/check-mail) — so the two can never
// describe the same message differently.
//
// ENVELOPES ONLY. No body, not even a snippet. A notification needs who and
// what-about, and a preview line would mean pulling message text through a code
// path that exists to wake the device, cached nowhere, logged nowhere, for a
// gain of a few words.
import type { ImapFlow } from "imapflow";
import { parseReferences } from "../imap/threading";

export interface NewMail {
  uid?: number;
  from?: string;
  fromName?: string;
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  /** references[0] — the thread root; see [./mail-locator]. */
  reference?: string;
}

/** A burst of mail should not be fifty notifications. What is over this is
 *  counted and reported as a total, not silently dropped. */
const MAX_REPORTED = 10;

export interface NewMailBatch {
  /** Newest-last, and never more than MAX_REPORTED of them. */
  messages: NewMail[];
  /** How many more were new but not described, so the caller can say so. */
  skipped: number;
  /**
   * The mailbox's UIDVALIDITY when this batch was read.
   *
   * A UID only means anything inside one incarnation of a mailbox. If the
   * provider rebuilds it, UIDs restart and a saved watermark of 48,000 is
   * suddenly above everything that exists — and because the watermark only ever
   * moves forwards, the catch-up path would report nothing for that mailbox
   * again, ever. Carrying this lets the shell notice and start over.
   */
  uidValidity: string;
  /**
   * The highest UID it is SAFE to record as handled.
   *
   * Never above a message we failed to describe. This is the single most
   * important value here: the watermark is monotonic, so anything it passes is
   * never notified by any path again, ever. A ceiling that claims more than was
   * actually looked at does not lose a message from the mailbox — it loses the
   * user ever being told it arrived.
   */
  highestUid: number;
}

/**
 * Everything unread above `since`, by UID.
 *
 * ONE COORDINATE SYSTEM, used by both background paths. The long poll used to
 * work in sequence numbers — "the mailbox got longer than when I opened it" —
 * while the watermark counted UIDs, and the two do not compose:
 *
 *   * archiving mail on another device shortens the mailbox, so the next
 *     arrivals never exceed the frozen count and are never reported;
 *   * mail landing between two polls is already inside the next poll's starting
 *     count, so it is invisible to a growth test;
 *   * and a sequence range re-numbers under an expunge, so the fetch describes
 *     the wrong message.
 *
 * A UID is stable, is what the watermark already speaks, and makes "what is new"
 * a question with an answer rather than an inference from a delta.
 */
export async function collectNewMail(
  client: ImapFlow,
  since: number,
  mailbox: { uidNext?: number; uidValidity?: bigint | number } | undefined,
): Promise<NewMailBatch> {
  const ceiling = Math.max(since, (mailbox?.uidNext ?? 1) - 1);
  // A string: UIDVALIDITY is a 32-bit unsigned value that imapflow hands back as
  // a BigInt, and it only ever needs to be compared for equality.
  const uidValidity = String(mailbox?.uidValidity ?? "");

  // No watermark yet: the first run after an install or a sign-out. There is no
  // way to tell new mail from the whole mailbox, and ten notifications for last
  // week's mail is the wrong answer — so record the position and report nothing.
  if (since <= 0) return { messages: [], skipped: 0, highestUid: ceiling, uidValidity };

  // Unread only. Mail already read on a laptop is not news, and the ceiling
  // still advances past it, so it is skipped once rather than re-examined for
  // ever.
  const found = await client.search({ uid: `${since + 1}:*`, seen: false }, { uid: true });
  // `N:*` is defined to return the last message even when its UID is below N,
  // so the range alone is not a filter.
  const fresh = (found || []).filter((u) => u > since).sort((a, b) => a - b);
  if (fresh.length === 0) return { messages: [], skipped: 0, highestUid: ceiling, uidValidity };

  // The NEWEST, not the oldest. Truncating from the wrong end meant that after a
  // night offline the user was told about the ten least interesting messages and
  // never heard about the rest.
  const intended = fresh.slice(-MAX_REPORTED);
  const messages = await summarizeMail(client, intended.join(","), { uid: true });

  // Did the fetch actually describe everything we asked for? `summarizeMail`
  // swallows a mid-fetch disconnect by contract, so a short answer is normal and
  // must not be mistaken for "there was nothing there".
  return {
    messages,
    uidValidity,
    skipped: fresh.length - intended.length,
    highestUid: safeWatermark(
      intended,
      messages.map((m) => m.uid).filter((u): u is number => !!u),
      ceiling,
    ),
  };
}

/**
 * The highest UID it is safe to record as handled.
 *
 * Two different things look like "fewer messages than UIDs" and they must not be
 * treated the same:
 *
 *   * we DECIDED not to describe some (the cap) — those are counted in `skipped`
 *     and reported as a total, so the user is told about them and the cursor may
 *     move on;
 *   * the FETCH dropped some — nobody has been told anything, so the cursor must
 *     stop below the first of them and leave the rest reportable.
 *
 * Getting this wrong is invisible and permanent: the watermark only ever moves
 * forwards, so a ceiling that claims more than was looked at silences those
 * messages in every path, for good.
 */
export function safeWatermark(
  intended: number[],
  described: number[],
  ceiling: number,
): number {
  const seen = new Set(described);
  const missed = intended.filter((u) => !seen.has(u));
  return missed.length ? Math.min(...missed) - 1 : ceiling;
}

/**
 * Describe the messages in `range` (a sequence or UID range).
 *
 * Never throws: a connection that drops mid-fetch still leaves whatever was read
 * already usable, and the caller's own answer ("something arrived") is worth
 * delivering without the details.
 */
export async function summarizeMail(
  client: ImapFlow,
  range: string,
  opts: { uid?: boolean } = {},
): Promise<NewMail[]> {
  const out: NewMail[] = [];
  try {
    for await (const msg of client.fetch(
      range,
      // `references` is fetched as a header because it is not part of ENVELOPE,
      // and it is the one field that identifies the thread ROOT — without it a
      // reply deep in a conversation would only ever resolve to its immediate
      // parent, which may key a different thread than the one being shown.
      { envelope: true, uid: true, headers: ["references"] },
      opts.uid ? { uid: true } : undefined,
    )) {
      const from = msg.envelope?.from?.[0];
      const refs = parseReferences(headerValue(msg.headers, "references"));
      out.push({
        uid: msg.uid,
        from: from?.address,
        fromName: from?.name,
        subject: msg.envelope?.subject,
        messageId: msg.envelope?.messageId,
        inReplyTo: msg.envelope?.inReplyTo,
        reference: refs[0],
      });
      if (out.length >= MAX_REPORTED) break;
    }
  } catch {
    /* dropped mid-fetch; what we have is still useful */
  }
  return out;
}

/** Read one header out of the raw block imapflow hands back. Folded (multi-line)
 *  values are unfolded, which References very often is. */
function headerValue(raw: Buffer | undefined, name: string): string | null {
  if (!raw) return null;
  const text = raw.toString("utf8").replace(/\r?\n[ \t]+/g, " ");
  const m = text.match(new RegExp(`^${name}:\\s*(.*)$`, "im"));
  return m ? m[1].trim() : null;
}
