// Classify the "other side" of a conversation so the UI can present it as a
// person chat, a channel (newsletter / mailing list), or a bot (no-reply /
// transactional). Drives the Chats / Channels / Bots split. Pure functions —
// no DB, no network.

export type SenderType = "person" | "channel" | "bot";

/**
 * Parse a raw RFC822 header block (as returned by IMAP BODY[HEADER.FIELDS (...)])
 * into a lowercase-keyed lookup. Handles header folding (continuation lines that
 * begin with whitespace) and repeated headers (values are joined with ", ").
 */
export function parseHeaderBlock(buf: Buffer | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!buf || buf.length === 0) return map;
  // Unfold: CRLF/LF followed by space or tab continues the previous header line.
  const unfolded = buf.toString("utf8").replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    if (!name) continue;
    const value = line.slice(idx + 1).trim();
    const prev = map.get(name);
    map.set(name, prev ? `${prev}, ${value}` : value);
  }
  return map;
}

export interface ClassifyInput {
  fromEmail: string | null;
  listId: string | null;
  listUnsubscribe: string | null;
  autoSubmitted: string | null;
  precedence: string | null;
}

// no-reply / automated / daemon-style local-parts → a machine, not a person.
const BOT_LOCALPART =
  /(^|[._-])(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|postmaster|bounce|automated|alert|alerts)([._-]|@|$)/;

/**
 * Decide whether one incoming message looks like it came from a person, a
 * subscribed channel, or an automated bot. Order matters: an opted-in bulk
 * signal (List-Id / List-Unsubscribe) means "channel" even from a no-reply
 * address, while a no-reply with no way to unsubscribe is a transactional bot.
 */
export function classifySender(i: ClassifyInput): SenderType {
  const from = (i.fromEmail ?? "").toLowerCase();
  const auto = (i.autoSubmitted ?? "").toLowerCase();
  const prec = (i.precedence ?? "").toLowerCase();

  // Mailing list / newsletter you opted into.
  if (i.listId) return "channel";
  if (i.listUnsubscribe) return "channel";
  if (prec === "bulk" || prec === "list") return "channel";

  // Auto-generated (Auto-Submitted: auto-generated/auto-replied) or a no-reply
  // address with no unsubscribe path → transactional bot.
  if (auto && auto !== "no") return "bot";
  if (BOT_LOCALPART.test(from)) return "bot";

  return "person";
}
