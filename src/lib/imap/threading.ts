// Pure helpers that turn an email's headers into a contact + thread grouping.
import { normalizeEmail, normalizeSubject } from "../utils";
import type { Direction } from "../db/types";

export interface Addr {
  name: string | null;
  address: string | null;
}

/** Parse a raw References header into an ordered list of message-ids. */
export function parseReferences(refs: string | null | undefined): string[] {
  if (!refs) return [];
  const m = refs.match(/<[^>]+>/g);
  return m ? m.map((s) => s.trim()) : [];
}

/**
 * Stable thread key. Replies carry the root message-id as references[0], and
 * the original message uses its own message-id — so both map to the same key.
 * Falls back to a subject+contact key when no message-ids are available.
 */
export function threadKeyFor(input: {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string | null;
  counterpartyEmail: string;
}): string {
  if (input.references.length > 0) return `mid:${input.references[0]}`;
  if (input.inReplyTo) return `mid:${input.inReplyTo}`;
  if (input.messageId) return `mid:${input.messageId}`;
  const subj = normalizeSubject(input.subject);
  return `subj:${input.counterpartyEmail}:${subj || "(no-subject)"}`;
}

/** 'out' when the message was sent by the logged-in account, else 'in'. */
export function directionFor(fromEmail: string | null, accountEmail: string): Direction {
  return normalizeEmail(fromEmail) === normalizeEmail(accountEmail) ? "out" : "in";
}

/**
 * The "other party" of the conversation — the contact this message belongs to.
 * For sent mail it's the first non-self recipient; for received it's the sender.
 */
export function counterpartyFor(input: {
  direction: Direction;
  from: Addr | null;
  to: Addr[];
  cc: Addr[];
  accountEmail: string;
}): Addr | null {
  const self = normalizeEmail(input.accountEmail);
  if (input.direction === "in") {
    return input.from && input.from.address ? input.from : null;
  }
  // outbound: pick the first recipient that isn't ourselves
  const recipients = [...input.to, ...input.cc].filter(
    (a) => a.address && normalizeEmail(a.address) !== self,
  );
  return recipients[0] ?? input.to[0] ?? null;
}
