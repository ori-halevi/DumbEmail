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
import { connectForAccount } from "../imap/client";
import { withAccountLock } from "../imap/lock";
import {
  getAttachment,
  getContact,
  getMessage,
  getThread,
  getThreadMessages,
  listThreadsByContact,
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

// ── Forward: pass existing messages along to someone else ───────────────────
// Email's real forwarding family — never a fabricated "share". Modes:
//  · "inline"  → standard Fwd with the original From/Date/Subject/To block kept
//                (attribution) + the original files re-attached. The default.
//  · "plain"   → the content only, no attribution — an honest new message that
//                happens to carry the same text (no provenance, no files).
//  · "eml"     → the raw original message attached as a .eml (message/rfc822),
//                fetched from IMAP — fully faithful, for reporting/escalation.
export type ForwardMode = "inline" | "plain" | "eml";

export interface ForwardInput {
  messageIds: string[];
  // Target — one of: an exact existing thread, an existing contact (→ their
  // latest thread), or raw recipients for a brand-new conversation.
  threadId?: string;
  contactId?: string;
  to?: { address: string; name: string | null }[];
  cc?: { address: string; name: string | null }[];
  mode: ForwardMode;
  fromAddress?: string;
}

function escapeForwardHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// One forwarded message as text + html. `withHeader` adds the standard
// "forwarded message" attribution block; without it, just the content.
function forwardBlock(m: MessageRow, withHeader: boolean): { text: string; html: string } {
  const text = (m.body_text?.trim() || m.snippet || "").trim();
  const html = m.body_html?.trim() ? m.body_html : textToHtml(text);
  if (!withHeader) return { text, html };
  const from = `${m.from_name?.trim() || ""} <${m.from_email ?? ""}>`.trim();
  const when = new Date(m.date).toLocaleString();
  const toList = parseAddrArray(m.to_json)
    .map((a) => a.address)
    .filter(Boolean)
    .join(", ");
  const headerText =
    `---------- הודעה שהועברה ----------\n` +
    `מאת: ${from}\n` +
    `תאריך: ${when}\n` +
    (m.subject ? `נושא: ${m.subject}\n` : "") +
    (toList ? `אל: ${toList}\n` : "");
  const headerHtml =
    `<div style="color:#555">---------- הודעה שהועברה ----------<br>` +
    `מאת: ${escapeForwardHtml(from)}<br>` +
    `תאריך: ${escapeForwardHtml(when)}<br>` +
    (m.subject ? `נושא: ${escapeForwardHtml(m.subject)}<br>` : "") +
    (toList ? `אל: ${escapeForwardHtml(toList)}<br>` : "") +
    `</div>`;
  return { text: `${headerText}\n${text}`, html: `${headerHtml}<br>${html}` };
}

// Re-attach the originals' (non-inline) files, loaded from the cache.
function collectAttachments(account: AccountRow, msgs: MessageRow[]): OutgoingAttachment[] {
  const out: OutgoingAttachment[] = [];
  for (const m of msgs) {
    let metas: AttachmentMeta[] = [];
    try {
      metas = JSON.parse(m.attachments_json ?? "[]");
    } catch {
      metas = [];
    }
    for (const meta of metas) {
      if (meta.inline) continue; // cid inline images belong to the body, not files
      const att = getAttachment(account.id, m.id, meta.index);
      if (att?.data) {
        out.push({
          filename: meta.filename || att.filename || "attachment",
          content: att.data as Buffer,
          contentType: meta.contentType || att.content_type || "application/octet-stream",
        });
      }
    }
  }
  return out;
}

// Fetch each original's raw RFC822 from IMAP and wrap it as a .eml attachment.
async function fetchEmlAttachments(
  account: AccountRow,
  msgs: MessageRow[],
): Promise<OutgoingAttachment[]> {
  const fetchable = msgs.filter((m) => m.imap_uid > 0);
  if (fetchable.length === 0) return [];
  const out: OutgoingAttachment[] = [];
  await withAccountLock(account.id, async () => {
    const client = await connectForAccount(account);
    try {
      const byMailbox = new Map<string, MessageRow[]>();
      for (const m of fetchable) {
        const list = byMailbox.get(m.mailbox) ?? [];
        list.push(m);
        byMailbox.set(m.mailbox, list);
      }
      for (const [mailbox, list] of byMailbox) {
        const lock = await client.getMailboxLock(mailbox);
        try {
          for (const m of list) {
            const full = await client.fetchOne(String(m.imap_uid), { source: true }, { uid: true });
            if (!full || !full.source) continue;
            const safe =
              (m.subject ?? "message").trim().replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) ||
              "message";
            out.push({
              filename: `${safe}.eml`,
              content: full.source as Buffer,
              contentType: "message/rfc822",
            });
          }
        } finally {
          lock.release();
        }
      }
    } finally {
      await client.logout().catch(() => {});
    }
  });
  return out;
}

export async function forwardMessages(
  account: AccountRow,
  input: ForwardInput,
): Promise<{ row: MessageRow; threadId: string; contactId: string }> {
  const msgs = input.messageIds
    .map((id) => getMessage(account.id, id))
    .filter((m): m is MessageRow => !!m)
    .sort((a, b) => a.date - b.date);
  if (msgs.length === 0) throw new Error("לא נמצאו הודעות להעברה");

  const base = (msgs[0].subject ?? "").trim();
  const subject = base ? (/^\s*fwd?\s*:/i.test(base) ? base : `Fwd: ${base}`) : "Fwd:";

  let body: string;
  let bodyHtml: string | null;
  let attachments: OutgoingAttachment[] = [];

  if (input.mode === "eml") {
    attachments = await fetchEmlAttachments(account, msgs);
    if (attachments.length === 0) throw new Error("לא ניתן לאחזר את ההודעה המקורית מהשרת");
    body = msgs.length > 1 ? "ההודעות המקוריות מצורפות כקבצים." : "ההודעה המקורית מצורפת כקובץ.";
    bodyHtml = textToHtml(body);
  } else {
    const blocks = msgs.map((m) => forwardBlock(m, input.mode === "inline"));
    body = blocks.map((b) => b.text).join("\n\n");
    bodyHtml = blocks.map((b) => b.html).join("<br><br>");
    if (input.mode === "inline") attachments = collectAttachments(account, msgs);
  }

  // Forward INTO an existing conversation when one is targeted — that's just a
  // reply whose body carries the forwarded content (email-native). Falls back to
  // a brand-new conversation for a raw address or a contact with no thread yet.
  let targetThreadId: string | null = null;
  let targetContactId: string | null = null;
  if (input.threadId) {
    const t = getThread(account.id, input.threadId);
    if (!t) throw new Error("שיחה לא נמצאה");
    targetThreadId = t.id;
    targetContactId = t.contact_id;
  } else if (input.contactId) {
    const latest = listThreadsByContact(account.id, input.contactId)[0];
    if (latest) {
      targetThreadId = latest.id;
      targetContactId = latest.contact_id;
    } else {
      const c = getContact(account.id, input.contactId);
      if (!c) throw new Error("איש קשר לא נמצא");
      return composeNew(account, {
        to: [{ address: c.email, name: c.name }],
        subject,
        body,
        bodyHtml,
        fromAddress: input.fromAddress,
        attachments,
      });
    }
  }

  if (targetThreadId && targetContactId) {
    const row = await sendReply(account, {
      threadId: targetThreadId,
      contactId: targetContactId,
      body,
      bodyHtml,
      replyToMessageId: null,
      replyAll: true,
      attachments,
    });
    return { row, threadId: targetThreadId, contactId: targetContactId };
  }

  if (!input.to || input.to.length === 0) throw new Error("בחר יעד להעברה");
  return composeNew(account, {
    to: input.to,
    cc: input.cc,
    subject,
    body,
    bodyHtml,
    fromAddress: input.fromAddress,
    attachments,
  });
}
