// Send a reply over SMTP and mirror it into the local cache immediately, so
// the message shows up in the chat without waiting for the next IMAP sync.
import crypto from "node:crypto";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type Mail from "nodemailer/lib/mailer";
import type { AccountRow, AttachmentMeta, MessageRow } from "../db/types";
import { getSmtpAuth } from "../imap/auth";
import { env } from "../env";
import { detectSmtpServer } from "./providers";
import { makeSnippetFor, normalizeEmail } from "../utils";
import { sanitizePrefs, DEFAULT_PREFS } from "../prefs/prefs";
import { textToHtml } from "../mail/quote";
import { formatHebrewDateTime } from "../mail/hebrew-date";
import { sanitizeEmailHtml } from "../mail/html";
import { linkifyHtml } from "../mail/linkify";
import {
  connectForAccount,
  appendToSentMailbox,
  smtpAutoFilesSent,
  saveImapDraft,
  deleteImapDraft,
} from "../imap/client";
import { withAccountLock } from "../imap/lock";
import {
  getAccountPrefs,
  getAttachment,
  getContact,
  getMessage,
  getThread,
  getThreadMessages,
  getThreadSilentBcc,
  listThreadsByContact,
  insertAttachment,
  insertSentMessage,
  listSendAsAddresses,
  markContactAsPerson,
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
  // Blind-copy recipients — never revealed to the other recipients, stored in
  // bcc_json on our own Sent copy only.
  bcc?: { address: string; name: string | null }[];
  // Send "as" this address (validated against the account's allowed send-as set).
  fromAddress?: string;
  // The caller's view of that allowed set — see resolveFrom. The zero-state relay
  // can only see this thread's slice of Sent, so the client ships the whole-mailbox
  // list; without it a real alias silently downgrades to the primary address.
  sendAsAddresses?: string[];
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
    // Validate too: addresses parsed from the parent's To/Cc headers can be junk
    // (no @, garbage) and would otherwise fail the send late or go to a bad box.
    if (!a || seen.has(a) || !EMAIL_RE.test(a)) return; // blanks, dupes, self, junk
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
//
// `knownSendAs` is the caller's own view of the allowed set, unioned with what we
// can see locally. It exists for the zero-state relay: listSendAsAddresses derives
// the aliases by scanning the `messages` table, but a relay route's :memory: DB
// holds only the slice the client shipped (one thread — or, for compose, nothing),
// so an alias the user really owns looks unknown and the send silently downgrades
// to the primary address. The browser holds the FULL Sent history, so it passes
// what it computed (identitiesLocalFirst — the same query, whole-mailbox).
//
// On trust: this does NOT widen the boundary. In zero-state the allowlist is
// already client-derived, since it's computed from client-shipped message rows — a
// client that wanted to poison it could ship a forged `out` row today. The real
// enforcement is upstream anyway: the provider's SMTP rejects a From it hasn't
// verified. This check stays as a guard against an accidental/unowned address.
function resolveFrom(
  account: AccountRow,
  candidate: string | undefined,
  knownSendAs?: string[],
): string {
  const c = normalizeEmail(candidate);
  if (!c) return account.email;
  const acct = normalizeEmail(account.email);
  if (c === acct) return account.email;
  const allowed = new Set(listSendAsAddresses(account.id));
  for (const a of knownSendAs ?? []) {
    const n = normalizeEmail(a);
    if (n) allowed.add(n);
  }
  if (allowed.has(c)) return c;
  const [cl, cd] = c.split("@");
  const [al, ad] = acct.split("@");
  if (cd === ad && cl.split("+")[0] === al) return c; // plus-tag of our address
  return account.email;
}

/** Is the symmetric read-receipts switch on for this account? Drives BOTH requesting
 *  a receipt on outgoing mail (here) and auto-sending one back on read (openThread).
 *  Read from the synced prefs (present in :memory: on the zero-state relay too, since
 *  the account row is hydrated with prefs_json). ON by default. */
export function readReceiptsOn(account: AccountRow): boolean {
  return { ...DEFAULT_PREFS, ...sanitizePrefs(getAccountPrefs(account.id)) }.readReceipts;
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
    // Bound each phase so a dead/slow SMTP host (e.g. a wrong guessed host for an
    // unmapped domain) fails fast instead of hanging the request for minutes.
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    // Validate the server certificate (off only via ALLOW_INSECURE_TLS).
    tls: { rejectUnauthorized: !env.allowInsecureTls },
    requireTLS: !server.secure,
  });
}

/** Compile a nodemailer mail-options object into its raw RFC822 bytes, so we can
 *  APPEND the exact same message to the real Sent mailbox. */
function buildRaw(mail: Mail.Options): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    new MailComposer(mail).compile().build((err, msg) =>
      err ? reject(err) : resolve(msg),
    );
  });
}

/**
 * Deliver a message over SMTP, then mirror a copy into the account's REAL Sent
 * mailbox over IMAP (the fidelity LAW — sent mail must exist in the actual
 * account, not only in our local cache). Skips the IMAP append for providers
 * whose SMTP already auto-files sent mail (Gmail) to avoid a duplicate.
 *
 * Throws ONLY when delivery wholly failed (no recipient accepted) so the caller
 * surfaces a real error and never mirrors a ghost "sent" message. A successful
 * delivery with a failed Sent-append is logged, not thrown (the mail is already
 * out; the local mirror still shows it and the next sync reconciles).
 */
async function deliver(
  account: AccountRow,
  transport: nodemailer.Transporter,
  mail: Mail.Options,
  sentDate: Date,
): Promise<void> {
  const info = await transport.sendMail(mail);
  const accepted = (info.accepted ?? []) as unknown[];
  const rejected = (info.rejected ?? []) as unknown[];
  if (accepted.length === 0 && rejected.length > 0) {
    throw new Error(`כל הנמענים נדחו: ${rejected.join(", ")}`);
  }
  if (rejected.length > 0) {
    console.error(
      "[send] some recipients were rejected (delivered to the rest):",
      rejected,
    );
  }
  if (!smtpAutoFilesSent(account)) {
    try {
      const raw = await buildRaw(mail);
      await withAccountLock(account.id, () =>
        appendToSentMailbox(account, raw, sentDate),
      );
    } catch (err) {
      console.error(
        "[send] Sent-folder append failed (message WAS delivered):",
        err,
      );
    }
  }
}

type SentInsert = Parameters<typeof insertSentMessage>[0];

/** Build an in-memory MessageRow matching what insertSentMessage would store, so
 *  a mirror that failed AFTER a successful SMTP send still has something to show
 *  (it gets replaced by the server's own copy on the next sync). */
function synthSentRow(m: SentInsert): MessageRow {
  return {
    id: `local-${crypto.randomUUID()}`,
    account_id: m.accountId,
    thread_id: m.threadId,
    contact_id: m.contactId,
    mailbox: "Sent",
    imap_uid: 0,
    message_id: m.messageId,
    in_reply_to: m.inReplyTo,
    refs: m.refs,
    from_email: m.fromEmail,
    from_name: m.fromName,
    to_json: m.toJson,
    cc_json: m.ccJson,
    subject: m.subject,
    date: m.date,
    // No server INTERNALDATE yet (this is a local mirror, imap_uid 0); use the send
    // time so recency ordering (which keys off internal_date) places it correctly
    // until the real Sent copy replaces it on the next sync.
    internal_date: m.date,
    direction: "out",
    snippet: m.snippet,
    body_text: m.bodyText,
    body_html: m.bodyHtml,
    has_body: 1,
    seen: 1,
    flagged: 0,
    has_attachments: m.hasAttachments ? 1 : 0,
    attachments_json: m.attachmentsJson,
    bcc_json: m.bccJson,
    send_state: "sent",
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    list_id: null,
    auth_results: null,
    gm_thrid: null,
    gm_labels: null,
    calendar_json: null,
    rsvp_status: null,
    receipt_requested: m.receiptRequested ? 1 : 0,
    read_receipt_at: null,
    dn_to: null,
    mdn_sent: 0,
    bounce_reason: null,
    // A just-sent message keeps its conversation active/visible in the Inbox list.
    in_inbox: 1,
    // No server RFC822.SIZE for a local mirror; the real Sent copy fills it on sync.
    rfc822_size: null,
    // We composed this message, so we know exactly whether it carries html — no
    // re-fetch is ever needed to find out.
    has_html_part: m.bodyHtml && m.bodyHtml.trim() ? 1 : 0,
  };
}

/**
 * Mirror a just-sent message into the cache. CRITICAL: the SMTP send has already
 * SUCCEEDED by the time this runs, so a cache-write failure must NEVER throw —
 * surfacing it as "send failed" would make the user re-send and double-deliver a
 * real email. We persist best-effort; on any DB failure we log and fall back to a
 * synthesized row, and the server's own copy reconciles on the next sync.
 */
function mirrorSentMessage(
  insert: SentInsert,
  accountId: string,
  attachments: OutgoingAttachment[],
  recomputeIds: { threadId: string; contactId: string },
): MessageRow {
  // Insert the message, its attachment blobs, and the aggregate recomputes as ONE
  // atomic unit, so a crash mid-write can't leave a message row whose
  // attachments_json promises files that aren't actually stored (broken download
  // chips) or with stale thread/contact counts.
  try {
    return transaction(() => {
      const row = insertSentMessage(insert);
      for (let i = 0; i < attachments.length; i++) {
        const a = attachments[i];
        insertAttachment({
          accountId,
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
      recomputeThread(recomputeIds.threadId);
      recomputeThreadParticipants(recomputeIds.threadId);
      recomputeContact(recomputeIds.contactId);
      return row;
    });
  } catch (err) {
    // The SMTP send already SUCCEEDED, so a cache-write failure must never throw —
    // surfacing it as "send failed" would make the user re-send and double-deliver.
    // Fall back to a synthesized row; the server's own copy reconciles on next sync.
    console.error("[send] mirror failed (message WAS delivered):", err);
    return synthSentRow(insert);
  }
}

/** Quote the parent message into an outgoing reply, so a looped-in person who
 *  wasn't on the thread gets the context. Quoted from text (safe, not raw HTML).
 *  The "כתב/ה:" attribution + blockquote let our own display collapse it later —
 *  BUT both must live inside a single `gmail_quote` wrapper (exactly how Gmail
 *  frames a quote). splitQuotedHtml cuts at the FIRST quote marker; without the
 *  wrapper it cuts at the <blockquote> and leaves the attribution line ("בתאריך …
 *  כתב/ה:") stranded in the visible bubble — the sender then sees raw email cruft
 *  above their own text. The wrapper is matched before the attribution, so the
 *  whole history block collapses cleanly for everyone. */
function buildHistoryQuote(parent: MessageRow): { text: string; html: string } {
  const who = parent.from_name?.trim() || parent.from_email || "";
  // Match the Hebrew attribution text — the runtime's default locale would emit a
  // bare English date ("Wed Jan 15 2025…") next to Hebrew words.
  const when = formatHebrewDateTime(new Date(parent.date));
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
    html: `<br><br><div class="gmail_quote">${textToHtml(attribution)}<blockquote style="margin:0;border-right:2px solid #ccc;padding-right:1ex;color:#555">${textToHtml(body)}</blockquote></div>`,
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

/** Pull a bare address out of a "Name <addr>" / "addr" header value. */
function extractAddress(s: string): string {
  const m = /<([^>]+)>/.exec(s);
  return normalizeEmail(m ? m[1] : s) || "";
}

/**
 * Reply to a read-receipt request with our OWN read receipt — a real MDN (RFC 8098
 * multipart/report). Only ever called from a deliberate user action; we never
 * auto-send, because sending one reveals that (and when) you read a message. The
 * MDN is machinery, not a chat message, so it's not mirrored into the cache.
 */
export async function sendMdn(
  account: AccountRow,
  opts: { to: string; originalMessageId: string | null; subject: string | null },
): Promise<void> {
  const to = extractAddress(opts.to);
  if (!to || !EMAIL_RE.test(to)) throw new Error("כתובת לא תקינה לאישור קריאה");
  const transport = buildTransport(account);
  const domain = account.email.split("@")[1] || "dumbemail.local";
  const boundary = `mdn_${crypto.randomUUID()}`;
  const mdnId = `<${crypto.randomUUID()}@${domain}>`;
  const fromHeader = account.display_name
    ? `${account.display_name} <${account.email}>`
    : account.email;
  const subject = `Read: ${(opts.subject ?? "").trim()}`.trim();

  const headers = [
    `From: ${fromHeader}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: ${mdnId}`,
    ...(opts.originalMessageId ? [`In-Reply-To: ${opts.originalMessageId}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"`,
  ];
  const dnFields = [
    `Reporting-UA: ${domain}; DumbEmail`,
    `Final-Recipient: rfc822; ${account.email}`,
    ...(opts.originalMessageId ? [`Original-Message-ID: ${opts.originalMessageId}`] : []),
    "Disposition: manual-action/MDN-sent-manually; displayed",
  ];
  // Blank lines between header block / parts are structural MIME — keep them.
  const raw = [
    ...headers,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Your message was displayed. This is an automatic read receipt.",
    "",
    `--${boundary}`,
    "Content-Type: message/disposition-notification",
    "",
    ...dnFields,
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n");

  await transport.sendMail({ envelope: { from: account.email, to }, raw });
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

  // Subject: keep the thread's subject, prefixed with Re: for a reply. Recognize
  // existing reply prefixes in the languages we strip elsewhere (EN/DE/SV/HE) so
  // we don't stack "Re: תגובה: …" or "Re: AW: …".
  let subject = (thread.subject ?? parent?.subject ?? "").trim();
  if (subject && !/^\s*(re|aw|sv|תגובה)\s*(\[\d+\])?\s*:/i.test(subject))
    subject = `Re: ${subject}`;

  // Threading headers so providers (and our resync) keep it in this conversation.
  // References must carry the FULL ancestor chain (RFC 5322 §3.6.4), not just the
  // immediate parent — otherwise a parent that stored a short/empty References can
  // make the reply split into a new conversation in the RECIPIENT's Gmail/Outlook.
  // Build it from every known message-id in the thread (oldest first) unioned with
  // the parent's own References chain, deduped, capped (root + most-recent ~19).
  const refSet = new Set<string>();
  for (const r of (parent?.refs ?? "").split(/\s+/)) if (r) refSet.add(r);
  for (const m of msgs) if (m.message_id) refSet.add(m.message_id);
  if (parent?.message_id) refSet.add(parent.message_id);
  let refs = [...refSet];
  if (refs.length > 20) refs = [refs[0], ...refs.slice(refs.length - 19)];
  const inReplyTo = parent?.message_id ?? null;

  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const transport = buildTransport(account);

  // Recipients: an explicit set from the composer's recipient editor (whisper to
  // a subset / loop someone in / drop someone) when provided, else the computed
  // reply-all set. Always excludes ourselves and de-dupes.
  const self = normalizeEmail(account.email);
  // Saved Messages (chat with yourself): the thread's counterparty is your own
  // address. Everything below would strip self and leave no recipient, so we
  // short-circuit to a single self-recipient and never carry cc/bcc.
  const isSelfChat = normalizeEmail(contact.email) === self;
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
  const to: Recipient[] = isSelfChat
    ? [{ address: self, name: account.display_name?.trim() || null }]
    : overrideTo.length
      ? overrideTo
      : computed.to;
  const cc: Recipient[] = isSelfChat ? [] : overrideTo.length ? [] : computed.cc;
  // Blind-copy recipients: clean, drop ourselves and anyone already in To/Cc.
  // Silent members of this thread (the 🟡 local layer) are auto-Bcc'd on every
  // outgoing message — they read along invisibly and never enter the visible
  // cast (recomputeThreadParticipants ignores bcc). A silent member who's also a
  // visible recipient is dropped here, so they're never double-addressed.
  const silentMembers = isSelfChat ? [] : getThreadSilentBcc(account.id, input.threadId);
  const bccSeen = new Set<string>([self, ...to.map((r) => r.address), ...cc.map((r) => r.address)]);
  const bcc = isSelfChat
    ? []
    : cleanRecipients([...(input.bcc ?? []), ...silentMembers], bccSeen);
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);

  // The HTML part: a sanitized, linkified version of the composed rich text (with its RTL
  // wrapper kept), or a linkified projection of the plain text. Sent as
  // multipart/alternative so recipients get proper rich text.
  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${linkifyHtml(sanitizeEmailHtml(input.bodyHtml))}</div>`
      : textToHtml(input.body);

  // Quote the answered message into the reply by default (real-email behavior) — this
  // is what catches up anyone newly looped in — but never in a note to yourself
  // (Saved Messages has no "other side"). The client gates this via the composer's
  // quote toggle; includeHistory carries that choice.
  const history = input.includeHistory && parent && !isSelfChat ? buildHistoryQuote(parent) : null;
  const finalText = history ? `${input.body}${history.text}` : input.body;
  const finalHtml = history ? `${bodyHtml}${history.html}` : bodyHtml;

  const fromAddr = resolveFrom(account, input.fromAddress, input.sendAsAddresses);

  const attachments = input.attachments ?? [];
  // Ask the recipient's client for a read receipt (MDN) when the user opted in —
  // a real Disposition-Notification-To header, never on a note to yourself.
  const requestReceipt = !isSelfChat && readReceiptsOn(account);
  const now = Date.now();
  const mail: Mail.Options = {
    from: account.display_name
      ? { name: account.display_name, address: fromAddr }
      : fromAddr,
    to: to.map(asField),
    cc: cc.length ? cc.map(asField) : undefined,
    bcc: bcc.length ? bcc.map(asField) : undefined,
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
    headers: requestReceipt ? { "Disposition-Notification-To": fromAddr } : undefined,
    date: new Date(now),
  };
  // Deliver over SMTP + append a copy to the real Sent mailbox (non-Gmail).
  await deliver(account, transport, mail, new Date(now));

  // Mirror the message (and its attachments) into the cache for instant display.
  const attMetas: AttachmentMeta[] = attachments.map((a, i) => ({
    index: i,
    filename: a.filename,
    contentType: a.contentType,
    size: a.content.length,
    inline: false,
    contentId: null,
  }));

  const row = mirrorSentMessage(
    {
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
      bccJson: bcc.length ? JSON.stringify(bcc) : null,
      subject: subject || null,
      date: now,
      bodyText: finalText,
      bodyHtml: finalHtml,
      snippet: makeSnippetFor(input.body, attMetas),
      attachmentsJson: attMetas.length ? JSON.stringify(attMetas) : null,
      hasAttachments: attMetas.length > 0,
      receiptRequested: requestReceipt,
    },
    account.id,
    attachments,
    { threadId: input.threadId, contactId },
  );
  // Replying IS a real back-and-forth — pull this contact into Chats even if an
  // earlier list-style message had latched them as a channel/bot.
  try {
    markContactAsPerson(contactId, input.threadId);
  } catch {
    /* non-fatal cosmetic classification */
  }
  return row;
}

// ── Drafts: mirror the composer's unsent text into the real IMAP Drafts mailbox ──
// The same threading/recipient computation as sendReply, but APPENDed (\Draft) to
// the account's Drafts folder instead of sent — so a half-written reply exists in
// the actual mailbox (visible in Gmail/Apple Mail, synced to other devices), faithful
// to native email. The real send still goes through sendReply, which recomputes
// everything; this draft only needs To/Subject/threading roughly right to read well.

export interface DraftInput {
  threadId: string;
  contactId: string;
  body: string; // plain-text projection (the composer's text)
  bodyHtml?: string | null; // composed rich text, if any
  replyToMessageId?: string | null;
  replyAll?: boolean;
  toOverride?: { address: string; name: string | null }[];
  fromAddress?: string;
  sendAsAddresses?: string[]; // see resolveFrom
  // Coordinates of the draft we last mirrored for this thread — deleted before the
  // new one is appended, so Drafts holds exactly one draft per conversation.
  prev?: { mailbox: string; uid: number } | null;
}

export async function saveDraft(
  account: AccountRow,
  input: DraftInput,
): Promise<{ uid: number | null; mailbox: string | null }> {
  const thread = getThread(account.id, input.threadId);
  if (!thread) throw new Error("שרשור לא נמצא");
  const contactId = thread.contact_id;
  const contact = getContact(account.id, contactId);
  if (!contact) throw new Error("איש קשר לא נמצא");

  const msgs = getThreadMessages(account.id, input.threadId);
  const parent =
    (input.replyToMessageId && msgs.find((m) => m.message_id === input.replyToMessageId)) ||
    msgs[msgs.length - 1] ||
    null;

  // Subject + threading headers, identical to sendReply, so the draft sits in the
  // right conversation in other clients and re-files correctly if it's ever synced.
  let subject = (thread.subject ?? parent?.subject ?? "").trim();
  if (subject && !/^\s*(re|aw|sv|תגובה)\s*(\[\d+\])?\s*:/i.test(subject))
    subject = `Re: ${subject}`;
  const refSet = new Set<string>();
  for (const r of (parent?.refs ?? "").split(/\s+/)) if (r) refSet.add(r);
  for (const m of msgs) if (m.message_id) refSet.add(m.message_id);
  if (parent?.message_id) refSet.add(parent.message_id);
  let refs = [...refSet];
  if (refs.length > 20) refs = [refs[0], ...refs.slice(refs.length - 19)];
  const inReplyTo = parent?.message_id ?? null;

  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const self = normalizeEmail(account.email);
  const isSelfChat = normalizeEmail(contact.email) === self;
  const overrideTo: Recipient[] = [];
  const seenTo = new Set<string>([self]);
  for (const r of input.toOverride ?? []) {
    const a = normalizeEmail(r.address);
    if (!a || seenTo.has(a)) continue;
    seenTo.add(a);
    overrideTo.push({ address: a, name: r.name?.trim() || null });
  }
  const computed = computeRecipients({
    replyAll: input.replyAll ?? true,
    parent,
    contact: { name: contact.name, email: contact.email },
    selfEmail: account.email,
  });
  const to: Recipient[] = isSelfChat
    ? [{ address: self, name: account.display_name?.trim() || null }]
    : overrideTo.length
      ? overrideTo
      : computed.to;
  const cc: Recipient[] = isSelfChat ? [] : overrideTo.length ? [] : computed.cc;
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);

  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${linkifyHtml(sanitizeEmailHtml(input.bodyHtml))}</div>`
      : textToHtml(input.body);
  // A reply draft stores only the TYPED text — deliberately NOT the quote. The quote is
  // send-time boilerplate that sendReply appends; baking it into the draft body would
  // double-quote on send, because the shelf "adopt draft" path loads the stored body
  // back into the composer (editorRef.innerHTML = d.html) and sendReply then appends the
  // quote a second time — compounding on every save→adopt→send cycle.
  const fromAddr = resolveFrom(account, input.fromAddress);

  const now = Date.now();
  const mail: Mail.Options = {
    from: account.display_name ? { name: account.display_name, address: fromAddr } : fromAddr,
    to: to.length ? to.map(asField) : undefined,
    cc: cc.length ? cc.map(asField) : undefined,
    subject: subject || undefined,
    text: input.body,
    html: bodyHtml,
    messageId,
    inReplyTo: inReplyTo ?? undefined,
    references: refs.length ? refs.join(" ") : undefined,
    date: new Date(now),
  };
  const raw = await buildRaw(mail);
  // Serialize IMAP work per account (the same lock the Sent-append uses) so a draft
  // mirror can't race the per-account connection with a concurrent sync/send.
  return withAccountLock(account.id, () =>
    saveImapDraft(account, raw, new Date(now), input.prev ?? null),
  );
}

export interface NewDraftInput {
  to: { address: string; name: string | null }[];
  subject: string;
  body: string; // plain-text projection
  bodyHtml?: string | null; // composed rich text, if any
  fromAddress?: string;
  sendAsAddresses?: string[]; // see resolveFrom
  // Coordinates of the draft we're editing — REPLACED (delete-then-append) so the
  // Drafts folder keeps one copy, not a duplicate on every re-save. Null = a new one.
  prev?: { mailbox: string; uid: number } | null;
}

/** Save a NEW-conversation draft (no thread yet) into the real IMAP Drafts mailbox —
 *  the "draft that would BE the first message" of a conversation that doesn't exist
 *  yet. The thread-less mirror of saveDraft: no In-Reply-To/References, just To /
 *  Subject / body. Used by the compose sheet's "save as draft" and the Drafts space. */
export async function saveNewDraft(
  account: AccountRow,
  input: NewDraftInput,
): Promise<{ uid: number | null; mailbox: string | null }> {
  const to: Recipient[] = [];
  const seen = new Set<string>();
  for (const r of input.to) {
    const a = normalizeEmail(r.address);
    if (!a || seen.has(a)) continue;
    seen.add(a);
    to.push({ address: a, name: r.name?.trim() || null });
  }
  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${linkifyHtml(sanitizeEmailHtml(input.bodyHtml))}</div>`
      : textToHtml(input.body);
  const fromAddr = resolveFrom(account, input.fromAddress, input.sendAsAddresses);
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);
  const now = Date.now();
  const mail: Mail.Options = {
    from: account.display_name ? { name: account.display_name, address: fromAddr } : fromAddr,
    to: to.length ? to.map(asField) : undefined,
    subject: input.subject.trim() || undefined,
    text: input.body,
    html: bodyHtml,
    messageId,
    date: new Date(now),
  };
  const raw = await buildRaw(mail);
  return withAccountLock(account.id, () =>
    saveImapDraft(account, raw, new Date(now), input.prev ?? null),
  );
}

/** Remove a previously-mirrored draft from IMAP (on send or discard). Best-effort:
 *  a failure just leaves a stray draft in the real folder, never blocks the action. */
export async function discardImapDraft(
  account: AccountRow,
  mailbox: string,
  uid: number,
): Promise<void> {
  await withAccountLock(account.id, () => deleteImapDraft(account, mailbox, uid));
}

// ── Compose: start a brand-new conversation ─────────────────────────────────

export interface ComposeInput {
  // Recipients of the first message. One → a 1:1 chat; two or more → a group
  // (a real To-set, so everyone sees each other — honest email "group chat").
  to: { address: string; name: string | null }[];
  cc?: { address: string; name: string | null }[];
  bcc?: { address: string; name: string | null }[];
  subject: string; // the conversation "topic" (may be empty)
  body: string; // plain-text projection (always present)
  bodyHtml?: string | null; // composed rich text, if any
  fromAddress?: string; // send "as" (validated against the allowed set)
  sendAsAddresses?: string[]; // the caller's view of that set — see resolveFrom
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
  const bcc = cleanRecipients(input.bcc ?? [], seen);
  // Saved Messages: a deliberate note to yourself is the one case where the
  // account's own address is a valid — and the only — recipient. Detected when
  // nothing survived the self/junk filter yet the user explicitly addressed self.
  const selfChat =
    to.length === 0 &&
    cc.length === 0 &&
    bcc.length === 0 &&
    [...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])].some(
      (r) => normalizeEmail(r.address) === self,
    );
  if (selfChat) to.push({ address: self, name: account.display_name?.trim() || null });
  if (to.length === 0) throw new Error("בחר לפחות נמען אחד תקין");

  // This new message is the thread's root: key on its own Message-ID.
  const domain = account.email.split("@")[1] || "dumbemail.local";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const threadKey = `mid:${messageId}`;
  const subject = input.subject.trim() || null;

  // The conversation's owner-contact is its first recipient (a group thread has
  // no single counterparty; recomputeThreadParticipants marks it is_group). We
  // create the contact/thread only AFTER the send succeeds (below), so a failed
  // send never leaves an orphaned, empty conversation behind.
  const owner = to[0];

  const transport = buildTransport(account);
  const asField = (r: Recipient) => (r.name ? { name: r.name, address: r.address } : r.address);

  // Rich HTML from the composer (sanitized + URLs linked), else a linkified text projection.
  const bodyHtml =
    input.bodyHtml && input.bodyHtml.trim()
      ? `<div dir="auto">${linkifyHtml(sanitizeEmailHtml(input.bodyHtml))}</div>`
      : textToHtml(input.body);

  const fromAddr = resolveFrom(account, input.fromAddress, input.sendAsAddresses);
  const attachments = input.attachments ?? [];
  // Ask for a read receipt (MDN) when opted in — never on a note to yourself.
  const requestReceipt = !selfChat && readReceiptsOn(account);

  const now = Date.now();
  const mail: Mail.Options = {
    from: account.display_name
      ? { name: account.display_name, address: fromAddr }
      : fromAddr,
    to: to.map(asField),
    cc: cc.length ? cc.map(asField) : undefined,
    bcc: bcc.length ? bcc.map(asField) : undefined,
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
    headers: requestReceipt ? { "Disposition-Notification-To": fromAddr } : undefined,
    date: new Date(now),
  };
  // Deliver over SMTP + append a copy to the real Sent mailbox (non-Gmail).
  await deliver(account, transport, mail, new Date(now));

  // Send succeeded — now it's safe to materialize the conversation and mirror.
  // A self-note (owner === you) opens a topic under your Saved Messages contact,
  // exactly like any other new conversation.
  const contactId = upsertContact(account.id, owner.address, owner.name);
  const threadId = upsertThread(account.id, contactId, threadKey, subject);

  // Mirror the message (and its attachments) into the cache for instant display.
  const attMetas: AttachmentMeta[] = attachments.map((a, i) => ({
    index: i,
    filename: a.filename,
    contentType: a.contentType,
    size: a.content.length,
    inline: false,
    contentId: null,
  }));

  const row = mirrorSentMessage(
    {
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
      bccJson: bcc.length ? JSON.stringify(bcc) : null,
      subject,
      date: now,
      bodyText: input.body,
      bodyHtml,
      snippet: makeSnippetFor(input.body, attMetas),
      attachmentsJson: attMetas.length ? JSON.stringify(attMetas) : null,
      hasAttachments: attMetas.length > 0,
      receiptRequested: requestReceipt,
    },
    account.id,
    attachments,
    { threadId, contactId },
  );
  // The user opened this conversation — it belongs in Chats, never Channels/Bots.
  try {
    markContactAsPerson(contactId, threadId);
  } catch {
    /* non-fatal cosmetic classification */
  }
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
  sendAsAddresses?: string[]; // see resolveFrom
  // The forwarder's own words, prepended above the forwarded block — one email,
  // exactly like a native "forward with a comment" (Gmail/Outlook). Plain text is
  // the source of truth; `noteHtml` is the composer's rich version when present.
  note?: string;
  noteHtml?: string | null;
}

function escapeForwardHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// One forwarded message as text + html. `withHeader` adds the standard
// "forwarded message" attribution block; without it, just the content.
function forwardBlock(m: MessageRow, withHeader: boolean): { text: string; html: string } {
  const text = (m.body_text?.trim() || m.snippet || "").trim();
  // The original body is attacker-controlled (it's a received email). Sanitize it
  // before re-emitting under our identity — every other outgoing path sanitizes,
  // this one used to pass the raw stored HTML straight through.
  const html = m.body_html?.trim() ? sanitizeEmailHtml(m.body_html) : textToHtml(text);
  if (!withHeader) return { text, html };
  const from = `${m.from_name?.trim() || ""} <${m.from_email ?? ""}>`.trim();
  // Hebrew forward header → format the date to match (not the runtime locale).
  const when = formatHebrewDateTime(new Date(m.date));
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
  // Wrap in a <blockquote> so the receiving end recognises this as quoted
  // forward content (splitQuotedHtml keys on the tag) and renders it as a
  // "ציטוט מ:" card instead of dumping the raw attribution block as the message
  // body. Plain mail clients just show a standard indented quote.
  return {
    text: `${headerText}\n${text}`,
    html: `<blockquote style="margin:0;border:0;padding:0">${headerHtml}<br>${html}</blockquote>`,
  };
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

// How many non-inline (real "file") attachments the messages declare — used to
// tell whether the cache had them all, or we need to pull from IMAP.
function declaredFileCount(msgs: MessageRow[]): number {
  let n = 0;
  for (const m of msgs) {
    try {
      const metas: AttachmentMeta[] = JSON.parse(m.attachments_json ?? "[]");
      n += metas.filter((meta) => !meta.inline).length;
    } catch {
      /* unparseable → counts as 0 */
    }
  }
  return n;
}

// Pull the originals' real files straight from IMAP (zero-state: the bytes were
// never synced into OPFS/cache, so collectAttachments comes up empty). One source
// fetch per message; cid-inline images (`related`) belong to the body and are
// skipped, mirroring collectAttachments' `meta.inline` filter.
async function fetchForwardAttachmentsFromImap(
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
            const parsed = await simpleParser(full.source as Buffer);
            for (const att of parsed.attachments ?? []) {
              if (att.related) continue; // cid inline image — part of the body
              out.push({
                filename: att.filename || "attachment",
                content: att.content as Buffer,
                contentType: att.contentType || "application/octet-stream",
              });
            }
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
  const subject = base
    ? /^\s*(fwd?|העברה)\s*(\[\d+\])?\s*:/i.test(base)
      ? base
      : `Fwd: ${base}`
    : "Fwd:";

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
    if (input.mode === "inline") {
      // Server-mode: the bytes are in the cache. Zero-state: they aren't (never
      // synced to OPFS), so collectAttachments comes up short — fall back to the
      // real files from IMAP so an inline forward never silently drops attachments.
      attachments = collectAttachments(account, msgs);
      if (attachments.length < declaredFileCount(msgs)) {
        attachments = await fetchForwardAttachmentsFromImap(account, msgs);
      }
    }
  }

  // Prepend the forwarder's own words above the forwarded content — one honest
  // email (note on top, forwarded block below), so it reads correctly in our chat
  // AND in any real mail client. In content-only/eml the note is just your words.
  const note = input.note?.trim();
  if (note) {
    body = `${note}\n\n${body}`;
    bodyHtml = `${input.noteHtml?.trim() || textToHtml(note)}<br><br>${bodyHtml}`;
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
        sendAsAddresses: input.sendAsAddresses,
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
    sendAsAddresses: input.sendAsAddresses,
    attachments,
  });
}
