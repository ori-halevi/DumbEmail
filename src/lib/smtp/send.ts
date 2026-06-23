// Send a reply over SMTP and mirror it into the local cache immediately, so
// the message shows up in the chat without waiting for the next IMAP sync.
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import type { AccountRow, AttachmentMeta, MessageRow } from "../db/types";
import { getSmtpAuth } from "../imap/auth";
import { env } from "../env";
import { detectSmtpServer } from "./providers";
import { makeSnippet, normalizeEmail } from "../utils";
import { textToHtml } from "../mail/quote";
import { sanitizeEmailHtml } from "../mail/html";
import {
  getContact,
  getThread,
  getThreadMessages,
  insertAttachment,
  insertSentMessage,
  listSendAsAddresses,
  recomputeContact,
  recomputeThread,
  recomputeThreadParticipants,
  transaction,
  upsertContact,
  upsertThread,
} from "../db/queries";

export interface OutgoingAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface SendInput {
  threadId: string;
  contactId: string;
  body: string; // plain-text projection (always present, for the text part + previews)
  bodyHtml?: string | null; // composed rich-text HTML, if the composer produced any
  replyToMessageId: string | null;
  // Reply to everyone on the parent (To = sender + original To, Cc kept) vs only
  // the sender. Default true; only meaningful for group threads.
  replyAll: boolean;
  // Explicit recipients chosen in the composer's recipient editor (whisper to a
  // subset / loop someone in / drop someone). When present, replaces the computed
  // reply-all set; everyone goes in To.
  toOverride?: { address: string; name: string | null }[];
  // Quote the parent message into the body, to catch up newly looped-in people.
  includeHistory?: boolean;
  // Send "as" this address (validated against the account's allowed send-as set).
  fromAddress?: string;
  attachments?: OutgoingAttachment[];
}

interface Recipient {
  name: string | null;
  address: string;
}

function parseAddrArray(json: string | null): { name?: string | null; address?: string | null }[] {
  if (!json) return [];
  try {
    const a = JSON.parse(json);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

/**
 * Work out who a reply goes to. Reply-all keeps the original sender plus the To
 * line as To and the original Cc as Cc (minus ourselves); otherwise we answer
 * just the sender. Always falls back to the thread's contact so a reply to our
 * own last message still has a recipient.
 */
function computeRecipients(args: {
  replyAll: boolean;
  parent: MessageRow | null;
  contact: { name: string | null; email: string };
  selfEmail: string;
}): { to: Recipient[]; cc: Recipient[] } {
  const self = normalizeEmail(args.selfEmail);
  const seen = new Set<string>([self]);
  const to: Recipient[] = [];
  const cc: Recipient[] = [];
  const push = (list: Recipient[], address?: string | null, name?: string | null) => {
    const a = normalizeEmail(address);
    if (!a || seen.has(a)) return; // skip blanks, ourselves, and duplicates
    seen.add(a);
    list.push({ address: a, name: name?.trim() || null });
  };

  const p = args.parent;
  if (p) {
    push(to, p.from_email, p.from_name); // always answer the sender
    if (args.replyAll) {
      for (const x of parseAddrArray(p.to_json)) push(to, x.address, x.name);
      for (const x of parseAddrArray(p.cc_json)) push(cc, x.address, x.name);
    }
  }
  if (to.length === 0) push(to, args.contact.email, args.contact.name);
  return { to, cc };
}

/** Build an SMTP transport for this account (shared by reply + unsubscribe). */
// Resolve the From: the requested send-as address when it's allowed (the account
// address, a known send-as alias, or a plus-tag of the account), else default —
// so a chosen identity can never be used to spoof an unrelated sender.
function resolveFrom(account: AccountRow, candidate: string | undefined): string {
  const c = normalizeEmail(candidate);
  if (!c) return account.email;
  const acct = normalizeEmail(account.email);
  if (c === acct) return account.email;
  if (listSendAsAddresses(account.id).includes(c)) return c;
  const [cl, cd] = c.split("@");
  const [al, ad] = acct.split("@");
  if (cd === ad && cl.split("+")[0] === al) return c; // plus-tag of our address
  return account.email;
}

function buildTransport(account: AccountRow) {
  const smtpAuth = getSmtpAuth(account);
  const server = detectSmtpServer(account.email);
  return nodemailer.createTransport({
    host: server.host,
    port: server.port,
    secure: server.secure,
    auth: smtpAuth.accessToken
      ? { type: "OAuth2", user: smtpAuth.user, accessToken: smtpAuth.accessToken }
      : { user: smtpAuth.user, pass: smtpAuth.pass ?? "" },
    // Validate the server certificate (off only via ALLOW_INSECURE_TLS).
    tls: { rejectUnauthorized: !env.allowInsecureTls },
    requireTLS: !server.secure,
  });
}

/** Quote the parent message into an outgoing reply, so a looped-in person who
 *  wasn't on the thread gets the context. Quoted from text (safe, not raw HTML).
 *  The "כתב/ה:" attribution + blockquote let our own display collapse it later. */
function buildHistoryQuote(parent: MessageRow): { text: string; html: string } {
  const who = parent.from_name?.trim() || parent.from_email || "";
  const when = new Date(parent.date).toLocaleString();
  const attribution = `בתאריך ${when}, ${who} כתב/ה:`;
  const body = (parent.body_text?.trim() || parent.snippet || "").trim();
  const quotedText = body
    ? body
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n")
    : "";
  return {
    text: `\n\n${attribution}\n${quotedText}`,
    html: `<br><br>${textToHtml(attribution)}<blockquote style="margin:0;border-right:2px solid #ccc;padding-right:1ex;color:#555">${textToHtml(body)}</blockquote>`,
  };
}

/** Send a List-Unsubscribe mailto request (RFC 2369). Best-effort; not mirrored. */
export async function sendUnsubscribeMail(
  account: AccountRow,
  target: { to: string; subject: string; body: string },
): Promise<void> {
  const transport = buildTransport(account);
  await transport.sendMail({
    from: account.display_name
      ? { name: account.display_name, address: account.email }
      : account.email,
    to: target.to,
    subject: target.subject,
    text: target.body,
  });
}

/** Send an iMIP RSVP (METHOD:REPLY) to a meeting organizer. Best-effort. */
export async function sendCalendarReply(
  account: AccountRow,
  opts: { to: string; subject: string; ics: string },
): Promise<void> {
  const transport = buildTransport(account);
  await transport.sendMail({
    from: account.display_name
      ? { name: account.display_name, address: account.email }
      : account.email,
    to: opts.to,
    subject: opts.subject,
    text: opts.subject,
    icalEvent: { method: "REPLY", content: opts.ics },
  });
}

export async function sendReply(account: AccountRow, input: SendInput): Promise<MessageRow> {
  const thread = getThread(account.id, input.threadId);
  if (!thread) throw new Error("שרשור לא נמצא");
  // The thread owns the contact — trust it over the (client-supplied) contactId
  // so a reply is always attributed to the conversation's real counterparty.
  const contactId = thread.contact_id;
  const contact = getContact(account.id, contactId);
  if (!contact) throw new Error("איש קשר לא נמצא");

  const msgs = getThreadMessages(account.id, input.threadId);
  const parent =
    (input.replyToMessageId && msgs.find((m) => m.message_id === input.replyToMessageId)) ||
    msgs[msgs.length - 1] ||
    null;

  // Subject: keep the thread's subject, prefixed with Re: for a reply.
  let subject = (thread.subject ?? parent?.subject ?? "").trim();
  if (subject && !/^\s*re\s*:/i.test(subject)) subject = `Re: ${subject}`;

  // Threading headers so providers (and our resync) keep it in this conversation.
  const refs: string[] = [];
  if (parent?.refs) refs.push(...parent.refs.split(/\s+/).filter(Boolean));
  if (parent?.message_id) refs.push(parent.message_id);
  const inReplyTo = parent?.message_id ?? null;

  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const transport = buildTransport(account);

  // Recipients: an explicit set from the composer's recipient editor (whisper to
  // a subset / loop someone in / drop someone) when provided, else the computed
  // reply-all set. Always excludes ourselves and de-dupes.
  const self = normalizeEmail(account.email);
  const overrideTo: Recipient[] = [];
  const seenTo = new Set<string>([self]);
  for (const r of input.toOverride ?? []) {
    const a = normalizeEmail(r.address);
    if (!a || seenTo.has(a)) continue;
    seenTo.add(a);
    overrideTo.push({ address: a, name: r.name?.trim() || null });
  }
  const computed = computeRecipients({
    replyAll: input.replyAll,
    parent,
    contact: { name: contact.name, email: contact.email },
    selfEmail: account.email,
  });
  const to = overrideTo.length ? overrideTo : computed.to;
  const cc = overrideTo.length ? [] : computed.cc;
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);

  // The HTML part: a sanitized version of the composed rich text (with its RTL
  // wrapper kept), or a linkified projection of the plain text. Sent as
  // multipart/alternative so recipients get proper rich text.
  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${sanitizeEmailHtml(input.bodyHtml)}</div>`
      : textToHtml(input.body);

  // Catch up newly looped-in people by quoting the parent into the body.
  const history = input.includeHistory && parent ? buildHistoryQuote(parent) : null;
  const finalText = history ? `${input.body}${history.text}` : input.body;
  const finalHtml = history ? `${bodyHtml}${history.html}` : bodyHtml;

  const fromAddr = resolveFrom(account, input.fromAddress);

  const attachments = input.attachments ?? [];
  await transport.sendMail({
    from: account.display_name
      ? { name: account.display_name, address: fromAddr }
      : fromAddr,
    to: to.map(asField),
    cc: cc.length ? cc.map(asField) : undefined,
    subject: subject || undefined,
    text: finalText,
    html: finalHtml,
    attachments: attachments.length
      ? attachments.map((a) => ({
          filename: a.filename,
          content: a.content,
          contentType: a.contentType,
        }))
      : undefined,
    messageId,
    inReplyTo: inReplyTo ?? undefined,
    references: refs.length ? refs.join(" ") : undefined,
  });

  // Mirror the message (and its attachments) into the cache for instant display.
  const attMetas: AttachmentMeta[] = attachments.map((a, i) => ({
    index: i,
    filename: a.filename,
    contentType: a.contentType,
    size: a.content.length,
    inline: false,
    contentId: null,
  }));

  const now = Date.now();
  const row = insertSentMessage({
    accountId: account.id,
    threadId: input.threadId,
    contactId,
    messageId,
    inReplyTo,
    refs: refs.length ? refs.join(" ") : null,
    fromEmail: fromAddr,
    fromName: account.display_name,
    toJson: JSON.stringify(to),
    ccJson: cc.length ? JSON.stringify(cc) : null,
    bccJson: null, // no BCC on a reply yet — wired for the P2 recipient model
    subject: subject || null,
    date: now,
    bodyText: finalText,
    bodyHtml: finalHtml,
    snippet: makeSnippet(input.body),
    attachmentsJson: attMetas.length ? JSON.stringify(attMetas) : null,
    hasAttachments: attMetas.length > 0,
  });

  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i];
    insertAttachment({
      accountId: account.id,
      messageId: row.id,
      idx: i,
      filename: a.filename,
      contentType: a.contentType,
      size: a.content.length,
      inline: false,
      contentId: null,
      data: a.content,
    });
  }

  transaction(() => {
    recomputeThread(input.threadId);
    recomputeThreadParticipants(input.threadId);
    recomputeContact(contactId);
  });
  return row;
}

// ── Compose: start a brand-new conversation ─────────────────────────────────

export interface ComposeInput {
  // Recipients of the first message. One → a 1:1 chat; two or more → a group
  // (a real To-set, so everyone sees each other — honest email "group chat").
  to: { address: string; name: string | null }[];
  cc?: { address: string; name: string | null }[];
  subject: string; // the conversation "topic" (may be empty)
  body: string; // plain-text projection (always present)
  bodyHtml?: string | null; // composed rich text, if any
  fromAddress?: string; // send "as" (validated against the allowed set)
  attachments?: OutgoingAttachment[];
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function cleanRecipients(
  list: { address: string; name: string | null }[],
  seen: Set<string>,
): Recipient[] {
  const out: Recipient[] = [];
  for (const r of list) {
    const a = normalizeEmail(r.address);
    if (!a || seen.has(a) || !EMAIL_RE.test(a)) continue; // blanks, dupes, self, junk
    seen.add(a);
    out.push({ address: a, name: r.name?.trim() || null });
  }
  return out;
}

/**
 * Open a new conversation: create its contact + thread and send the first
 * message over SMTP, mirroring it into the cache like sendReply does. This
 * message is the thread root, so the thread key is its own Message-ID — a reply
 * (which References this id) lands back in the same thread on the next sync.
 * Returns the new thread/contact ids so the client can navigate into the chat.
 *
 * Note: providers that rewrite the Message-ID of sent mail (Outlook/iCloud/Yahoo)
 * could surface the synced copy as a second thread, since the round-trip key no
 * longer matches; Gmail preserves the id we set, so the round-trip is exact.
 */
export async function composeNew(
  account: AccountRow,
  input: ComposeInput,
): Promise<{ row: MessageRow; threadId: string; contactId: string }> {
  const self = normalizeEmail(account.email);
  const seen = new Set<string>([self]);
  const to = cleanRecipients(input.to, seen);
  const cc = cleanRecipients(input.cc ?? [], seen);
  if (to.length === 0) throw new Error("בחר לפחות נמען אחד תקין");

  // This new message is the thread's root: key on its own Message-ID.
  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const threadKey = `mid:${messageId}`;
  const subject = input.subject.trim() || null;

  // The conversation's owner-contact is its first recipient (a group thread has
  // no single counterparty; recomputeThreadParticipants marks it is_group).
  const owner = to[0];
  const contactId = upsertContact(account.id, owner.address, owner.name);
  const threadId = upsertThread(account.id, contactId, threadKey, subject);

  const transport = buildTransport(account);
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);

  // Rich HTML from the composer (sanitized), else a linkified text projection.
  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${sanitizeEmailHtml(input.bodyHtml)}</div>`
      : textToHtml(input.body);

  const fromAddr = resolveFrom(account, input.fromAddress);
  const attachments = input.attachments ?? [];

  await transport.sendMail({
    from: account.display_name
      ? { name: account.display_name, address: fromAddr }
      : fromAddr,
    to: to.map(asField),
    cc: cc.length ? cc.map(asField) : undefined,
    subject: subject || undefined,
    text: input.body,
    html: bodyHtml,
    attachments: attachments.length
      ? attachments.map((a) => ({
          filename: a.filename,
          content: a.content,
          contentType: a.contentType,
        }))
      : undefined,
    messageId,
  });

  // Mirror the message (and its attachments) into the cache for instant display.
  const attMetas: AttachmentMeta[] = attachments.map((a, i) => ({
    index: i,
    filename: a.filename,
    contentType: a.contentType,
    size: a.content.length,
    inline: false,
    contentId: null,
  }));

  const now = Date.now();
  const row = insertSentMessage({
    accountId: account.id,
    threadId,
    contactId,
    messageId,
    inReplyTo: null,
    refs: null,
    fromEmail: fromAddr,
    fromName: account.display_name,
    toJson: JSON.stringify(to),
    ccJson: cc.length ? JSON.stringify(cc) : null,
    bccJson: null,
    subject,
    date: now,
    bodyText: input.body,
    bodyHtml,
    snippet: makeSnippet(input.body),
    attachmentsJson: attMetas.length ? JSON.stringify(attMetas) : null,
    hasAttachments: attMetas.length > 0,
  });

  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i];
    insertAttachment({
      accountId: account.id,
      messageId: row.id,
      idx: i,
      filename: a.filename,
      contentType: a.contentType,
      size: a.content.length,
      inline: false,
      contentId: null,
      data: a.content,
    });
  }

  transaction(() => {
    recomputeThread(threadId);
    recomputeThreadParticipants(threadId);
    recomputeContact(contactId);
  });
  return { row, threadId, contactId };
}
