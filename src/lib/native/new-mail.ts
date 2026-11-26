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

/** A burst of mail should be one or two notifications, not fifty. */
const MAX_REPORTED = 10;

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
  const m = text.match(new RegExp(`^${name}:\s*(.*)$`, "im"));
  return m ? m[1].trim() : null;
}
