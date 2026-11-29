// The sync engine: pulls envelopes/bodies from IMAP into the SQLite cache.
// Designed to be incremental — light on login, more on demand. Beyond pulling
// new mail it also reconciles: refreshes read/flag state and drops messages
// that were deleted on the server, so the cache doesn't drift from the mailbox.
import { isStateMessage } from "../state-sync/model";
import type { ImapFlow, FetchMessageObject, FetchQueryObject } from "imapflow";
import { parseMail } from "../mail/parse";
import type { AccountRow, AttachmentMeta, MessageRow } from "../db/types";
import { pickSyncMailboxes } from "./client";
import { withPooledClient } from "./pool";
import { isGmail } from "./providers";
import { classifySender, parseHeaderBlock, type SenderType } from "../mail/classify";
import { isInvitationMethod, parseIcs } from "../mail/ical";
import { withAccountLock } from "./lock";
import {
  counterpartyFor,
  directionFor,
  parseReferences,
  threadKeyFor,
  type Addr,
} from "./threading";
import {
  adoptServerIdentity,
  deleteContactCache,
  deleteMailboxMessages,
  deleteMessageById,
  deleteThreadCache,
  getContactDirectMessageStubs,
  getThreadMessageStubs,
  getThreadInboxStubs,
  getContactInboxStubs,
  setMessageInbox,
  type InboxStub,
  tombstoneMessageIds,
  type DeletableMessage,
  getMessagesInRange,
  getMessagesMissingBody,
  getMailboxMessageStubs,
  listMailboxUids,
  getPendingSentMessages,
  getMessage,
  getSyncState,
  getThread,
  getThreadByKey,
  getThreadByGmThrid,
  getUnseenThreadMessages,
  getUnseenContactMessages,
  listThreadsByContact,
  markThreadUnread,
  markContactRead,
  markContactUnread,
  insertAttachment,
  insertMessageEnvelope,
  setThreadSenderType,
  setContactSenderType,
  markAccountSynced,
  markAccountSyncError,
  markThreadRead,
  markReadReceipt,
  markMdnSent,
  markBounced,
  setBounceReason,
  messageIdExists,
  recomputeContact,
  recomputeThread,
  recomputeThreadParticipants,
  setMessageFlaggedLocal,
  setMessageBody,
  transaction,
  updateMessageFlagsByUid,
  upsertContact,
  upsertSyncState,
  upsertThread,
} from "../db/queries";
import { makeSnippet, makeSnippetFor, normalizeEmail, normalizeSubject } from "../utils";
import { htmlReferencesCid, htmlToText, sanitizeEmailHtml } from "../mail/html";
import { sendMdn, readReceiptsOn } from "../smtp/send";

const INITIAL_BATCH = 250; // most-recent messages pulled on first login
const NEW_FETCH_CAP = 500; // safety cap when catching up on new mail
const BACKFILL_WINDOW = 200; // UID window pulled per "load older" request
const RECONCILE_WINDOW = 300; // recent UID window re-checked for flag/expunge changes

// The full-mailbox expunge sweep (UID SEARCH ALL) is much heavier than the
// windowed flag fetch — on a large All-Mail it returns every UID. The poll runs
// ~every 25s, so we gate the sweep to this cadence per mailbox and let the cheap
// windowed reconcile catch recent deletions on every sync. In-memory: a restart
// just runs one sooner (harmless). Old (out-of-window) expunges aren't urgent.
const DEEP_RECONCILE_INTERVAL_MS = 30 * 60_000; // ≤ once / 30 min / mailbox
const lastDeepReconcile = new Map<string, number>();

// Headers we capture per message: references (threading) plus the signals that
// power classification, one-tap unsubscribe, mailing-list identity and the
// verified-sender badge. On Gmail we also pull X-GM-THRID/X-GM-LABELS.
function envelopeQuery(host: string): FetchQueryObject {
  const query: FetchQueryObject = {
    uid: true,
    envelope: true,
    flags: true,
    internalDate: true,
    // RFC822.SIZE captured here so openThread can enforce its render ceiling without
    // a separate per-message size FETCH on first open.
    size: true,
    bodyStructure: true,
    headers: [
      "references",
      "list-unsubscribe",
      "list-unsubscribe-post",
      "list-id",
      "authentication-results",
      "auto-submitted",
      "precedence",
      // A read-receipt request from the sender — stored so we can (Phase 2) offer
      // to reply with an MDN. The MDN we RECEIVE back is detected via bodyStructure.
      "disposition-notification-to",
    ],
  };
  if (isGmail(host)) {
    query.threadId = true; // X-GM-THRID
    query.labels = true; // X-GM-LABELS
  }
  return query;
}

function toAddrs(list: { name?: string; address?: string }[] | undefined): Addr[] {
  return (list ?? []).map((a) => ({
    name: a.name?.trim() || null,
    address: a.address ? a.address.trim() : null,
  }));
}

// ── Sent-mirror matching helpers ─────────────────────────────────────────────
// When the server's copy of a reply we already mirrored locally (uid 0) comes
// back, we must re-point the mirror at its real UID/Message-ID. We CANNOT match
// on the message's own Message-ID — providers (Gmail/Outlook/iCloud/Yahoo) rewrite
// it on send. So we match on the signals that survive the round-trip: what we
// replied TO (In-Reply-To) and WHO we sent to (recipient set). These are far
// stronger than the old subject+time heuristic (a same-subject re-send minutes
// apart routinely tripped it).
function normMid(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.replace(/[<>]/g, "").trim().toLowerCase();
  return t || null;
}
function recipientSet(addrs: { address?: string | null }[] | null | undefined): string {
  return (addrs ?? [])
    .map((a) => (a.address ? a.address.trim().toLowerCase() : ""))
    .filter(Boolean)
    .sort()
    .join(",");
}
function recipientSetFromJson(toJson: unknown, ccJson: unknown): string {
  const parse = (v: unknown): { address?: string | null }[] => {
    if (typeof v !== "string" || !v) return [];
    try {
      const a = JSON.parse(v);
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  return recipientSet([...parse(toJson), ...parse(ccJson)]);
}

/**
 * True if the message's MIME structure carries a text/html part — i.e. it is meant
 * to render as a rich mail. Free at envelope sync (BODYSTRUCTURE is already in the
 * fetch), and the reference the body fetch is checked against: a stored body with no
 * html on a message that HAS an html part is a broken download, not a plain-text
 * mail, so it can be re-fetched instead of being read as raw text forever.
 */
function structureHasHtml(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { type?: string; disposition?: string; childNodes?: unknown[] };
  // An html part offered as a downloadable .html FILE is an attachment, not the body.
  if (
    (n.type ?? "").toLowerCase() === "text/html" &&
    (n.disposition ?? "").toLowerCase() !== "attachment"
  ) {
    return true;
  }
  if (Array.isArray(n.childNodes)) return n.childNodes.some(structureHasHtml);
  return false;
}

function structureHasAttachments(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { disposition?: string; childNodes?: unknown[] };
  if (n.disposition && n.disposition.toLowerCase() === "attachment") return true;
  if (Array.isArray(n.childNodes)) return n.childNodes.some(structureHasAttachments);
  return false;
}

/**
 * True if this message is an MDN (read receipt) — a multipart/report carrying a
 * `message/disposition-notification` part (RFC 8098). That inner part is the
 * definitive marker, so we detect it from the body structure rather than guessing
 * from the subject. These are machinery, not chat messages: the caller suppresses
 * them and instead flips the original message we sent to "read".
 */
function structureIsMdn(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { type?: string; childNodes?: unknown[] };
  if ((n.type ?? "").toLowerCase() === "message/disposition-notification") return true;
  if (Array.isArray(n.childNodes)) return n.childNodes.some(structureIsMdn);
  return false;
}

/**
 * True if this message is a DSN (delivery status notification / "bounce") — a
 * multipart/report carrying a `message/delivery-status` part (RFC 3464). The
 * mirror of an MDN: instead of "read", it reports what happened to a message we
 * sent (delivered / delayed / failed). We use it to flip our sent message to
 * "bounced", then suppress the mailer-daemon mail itself.
 */
function structureIsDsn(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { type?: string; childNodes?: unknown[] };
  if ((n.type ?? "").toLowerCase() === "message/delivery-status") return true;
  if (Array.isArray(n.childNodes)) return n.childNodes.some(structureIsDsn);
  return false;
}

function refsFromHeaders(headers: Buffer | undefined): string[] {
  if (!headers) return [];
  return parseReferences(headers.toString("utf8"));
}

interface Touched {
  contacts: Set<string>;
  threads: Set<string>;
  inserted: number;
}

/** Convert one fetched envelope into contact/thread/message rows. */
function ingestEnvelope(
  account: AccountRow,
  mailbox: string,
  msg: FetchMessageObject,
  touched: Touched,
): void {
  const env = msg.envelope;
  if (!env) return;

  // A draft is a message that hasn't happened yet — it must never become a chat
  // bubble (it would read as SENT, direction "out", filed into the right thread by
  // its own In-Reply-To/References). Gmail's All-Mail — the only mailbox we sync
  // there — CONTAINS the Drafts folder's messages, so without this guard every
  // mirrored or Gmail-authored draft ingests as a sent message. Drafts reach the
  // composer through their own channel (relay-draft kind:"list") instead.
  if (msg.flags?.has("\\Draft") || msg.labels?.has("\\Draft")) return;

  const from = toAddrs(env.from)[0] ?? null;
  const to = toAddrs(env.to);
  const cc = toAddrs(env.cc);
  const direction = directionFor(from?.address ?? null, account.email);
  const counterparty =
    counterpartyFor({ direction, from, to, cc, accountEmail: account.email }) ??
    from ?? { name: null, address: account.email };

  const contactEmail =
    normalizeEmail(counterparty.address) || normalizeEmail(from?.address) || account.email;
  const references = refsFromHeaders(msg.headers as Buffer | undefined);
  const hdrs = parseHeaderBlock(msg.headers as Buffer | undefined);
  const listUnsubscribe = hdrs.get("list-unsubscribe") ?? null;
  // RFC 8058: only when the sender ALSO sends this header may we unsubscribe by
  // POSTing to the https target — it's their promise that one POST is enough and
  // no human has to fill in a form. Without it, an https target stays a link.
  const listUnsubscribePost = hdrs.get("list-unsubscribe-post") ?? null;
  const listId = hdrs.get("list-id") ?? null;
  const authResults = hdrs.get("authentication-results") ?? null;
  const dnTo = hdrs.get("disposition-notification-to") ?? null;
  const autoSubmitted = hdrs.get("auto-submitted") ?? null;
  const precedence = hdrs.get("precedence") ?? null;
  const gmThrid = msg.threadId ?? null; // X-GM-THRID, when present
  const gmLabels =
    msg.labels && msg.labels.size ? JSON.stringify([...msg.labels]) : null;
  // Inbox membership (drives the Inbox-vs-Archived split). Your own outgoing
  // messages keep a conversation active until you explicitly archive it (so a
  // freshly-composed chat never vanishes); incoming mail follows the server's
  // real Inbox state — Gmail syncs only All-Mail so the \Inbox label is the
  // signal, every other provider syncs the INBOX folder directly.
  const inInbox =
    direction === "out"
      ? true
      : isGmail(account.imap_host)
        ? (msg.labels?.has("\\Inbox") ?? false)
        : mailbox.toUpperCase() === "INBOX";
  const messageId =
    env.messageId || `<uid-${msg.uid}@${mailbox.replace(/\s+/g, "_")}>`;
  // Fall back to "now" rather than epoch 0 for a date-less message — a 1970 date
  // would sort it to the top of its thread and could be picked as the subject.
  const date = new Date(env.date ?? msg.internalDate ?? Date.now()).getTime();
  // The IMAP server's INTERNALDATE: when this message actually landed in the real
  // mailbox — exactly what Gmail shows, and the ground truth for ALL recency
  // ordering. The `date` above is the sender-controlled Date: header (display only):
  // a skewed/forged clock must never push a chat to the wrong place in the list.
  const internalDate = msg.internalDate ? new Date(msg.internalDate).getTime() : null;
  const subject = env.subject ?? null;

  // A read receipt (MDN) — machinery, NEVER a chat bubble, in EITHER direction:
  //  • INCOMING (the recipient's client confirming our message was read): flip the
  //    original message we sent to "read" (✓✓), then drop the MDN. Original named by
  //    In-Reply-To (RFC 8098), References tail as fallback; if unrecognized we still
  //    drop the noise.
  //  • OUTGOING (our OWN auto-sent receipt, which Gmail files into All-Mail/Sent):
  //    must be suppressed too, or the reader sees their own "Your message was
  //    displayed" notice as an outgoing bubble (with the disposition-notification
  //    part shown as an attachment). The `direction === "in"` guard used to let this
  //    copy through — that was the leak.
  // The app's own local-layer records (pins, custom names, tombstones), which
  // travel in a folder of the user's own mailbox so they can reach their other
  // devices without a server. Machinery, never a chat bubble — exactly like the
  // receipts below.
  //
  // This check cannot be "skip that folder": on Gmail the sync reads All Mail,
  // and All Mail contains every label, so there is nowhere to put a message that
  // is out of its way. It is recognised by its Message-ID domain, which is
  // reserved (RFC 2606) and therefore cannot collide with real mail.
  if (isStateMessage(env.messageId)) return;

  if (structureIsMdn(msg.bodyStructure)) {
    if (direction === "in") {
      const original = env.inReplyTo ?? references[references.length - 1] ?? null;
      if (original) markReadReceipt(account.id, original, date);
    }
    return;
  }

  // A DSN (delivery-status report) about a message we sent. It's machinery, not a chat
  // bubble, so suppress it once we can tie it to a message we hold. But do NOT decide
  // "bounced" from the multipart/report STRUCTURE alone: a DSN also reports success
  // (delivered/relayed) and transient delay, and flagging those "not delivered" is
  // exactly the bug. The failed-vs-delivered call needs the DSN body, so it's made in
  // the second pass (dsnIsFailure). An unattributable DSN still falls through and is
  // shown, so the user learns something happened.
  if (direction === "in" && structureIsDsn(msg.bodyStructure)) {
    const original = env.inReplyTo ?? references[references.length - 1] ?? null;
    if (original && messageIdExists(account.id, original)) return;
  }

  const threadKey = threadKeyFor({
    messageId: env.messageId ?? null,
    inReplyTo: env.inReplyTo ?? null,
    references,
    subject,
    counterpartyEmail: contactEmail,
  });

  // A conversation belongs to a single contact (its owner). When the thread
  // already exists (e.g. a reply-all from a different person), keep its owner
  // so message.contact_id always matches thread.contact_id — otherwise the new
  // sender would surface as a "ghost" contact with zero openable threads.
  //
  // Gmail's own thread id is authoritative: if we've already filed a message
  // under this X-GM-THRID, join that exact conversation even when References/
  // subject would key it elsewhere — matching what Gmail shows. We DON'T key the
  // thread by THRID (compose/reply round-trips depend on the stable mid: key),
  // only redirect into the established thread when one exists.
  const existingThread =
    (gmThrid ? getThreadByGmThrid(account.id, gmThrid) : undefined) ??
    getThreadByKey(account.id, threadKey);
  const contactId = existingThread
    ? existingThread.contact_id
    : upsertContact(account.id, contactEmail, counterparty.name);
  const threadId = upsertThread(
    account.id,
    contactId,
    existingThread ? existingThread.thread_key : threadKey,
    subject,
    // Stamp the thread with this message's Gmail THRID (COALESCE keeps the first one).
    // So a later same-THRID message resolves the home thread by a direct thread lookup
    // even if this establishing message has aged out of the relay's stub window.
    gmThrid,
  );

  const flags = msg.flags ?? new Set<string>();
  const hasAttachments = structureHasAttachments(msg.bodyStructure);

  // If this is the server's copy of a reply we already mirrored locally (uid 0
  // placeholder), adopt its identity instead of inserting a duplicate. Some
  // providers (Outlook/iCloud/Yahoo) rewrite the Message-ID, which would
  // otherwise defeat the UNIQUE(message_id) dedup and show the reply twice.
  if (direction === "out" && existingThread && !messageIdExists(account.id, messageId)) {
    const pending = getPendingSentMessages(account.id, threadId).filter(
      (m) => normalizeSubject(m.subject) === normalizeSubject(subject),
    );
    if (pending.length >= 1) {
      // Score each candidate by signals a provider does NOT rewrite (unlike the
      // message's own Message-ID — the reason we can't just dedup on it):
      //   • In-Reply-To — the parent we replied to; preserved verbatim. Decisive:
      //     a DIFFERENT reply-target means a different send (strong negative).
      //   • Recipient set (to+cc) — who we addressed; narrows composes that carry
      //     no In-Reply-To, and contradicts an unrelated message to other people.
      // Time is only a TIE-BREAKER now (the old standalone 10-minute window was far
      // too loose — re-sending a same-subject message minutes apart is routine and
      // got silently swallowed onto the wrong bubble).
      const serverIrt = normMid(env.inReplyTo);
      const serverRcpts = recipientSet([...(env.to ?? []), ...(env.cc ?? [])]);
      const scored = pending.map((m) => {
        const mIrt = normMid(m.in_reply_to);
        const mRcpts = recipientSetFromJson(m.to_json, m.cc_json);
        let score = 0;
        // In-Reply-To dominates: a matching reply-target almost certainly means the
        // same send even if the recipient list was tweaked (reply vs reply-all, a
        // dropped cc), so +3 outweighs a single recipient mismatch (-2). A
        // DIFFERENT reply-target is a strong "not this one" (-3).
        if (serverIrt && mIrt) score += serverIrt === mIrt ? 3 : -3;
        if (serverRcpts && mRcpts) score += serverRcpts === mRcpts ? 1 : -2;
        return { m, score, dt: Math.abs(m.date - date) };
      });
      scored.sort((a, b) => b.score - a.score || a.dt - b.dt);
      const top = scored[0];
      // Adopt on a POSITIVE stable-signal match, or — only when neither side
      // carries any comparable signal (degenerate/legacy mirrors) — a STRICT
      // closest-in-time within 2 minutes. A contradicting signal (negative score)
      // never adopts: it's genuinely a different message, inserted fresh below.
      const TIE_WINDOW = 2 * 60_000;
      if (top.score > 0 || (top.score === 0 && top.dt < TIE_WINDOW)) {
        adoptServerIdentity(top.m.id, messageId, mailbox, msg.uid, hasAttachments);
        touched.contacts.add(contactId);
        touched.threads.add(threadId);
        return;
      }
    }
  }

  const inserted = insertMessageEnvelope({
    accountId: account.id,
    threadId,
    contactId,
    mailbox,
    imapUid: msg.uid,
    messageId,
    inReplyTo: env.inReplyTo ?? null,
    refs: references.join(" ") || null,
    fromEmail: normalizeEmail(from?.address) || null,
    fromName: from?.name ?? null,
    toJson: JSON.stringify(to),
    ccJson: cc.length ? JSON.stringify(cc) : null,
    subject,
    date,
    internalDate,
    direction,
    snippet: null,
    seen: flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    hasAttachments,
    attachmentsJson: null,
    listUnsubscribe,
    listUnsubscribePost,
    listId,
    authResults,
    gmThrid,
    gmLabels,
    dnTo,
    inInbox,
    rfc822Size: typeof msg.size === "number" ? msg.size : null,
    hasHtmlPart: structureHasHtml(msg.bodyStructure),
  });

  // Tag both the conversation and the contact as person / channel / bot from
  // the incoming side. The contact-level tag drives the main-list tabs.
  if (direction === "in") {
    const senderType = classifySender({
      fromEmail: normalizeEmail(from?.address) || null,
      listId,
      listUnsubscribe,
      autoSubmitted,
      precedence,
    });
    setThreadSenderType(threadId, senderType);
    setContactSenderType(contactId, senderType);
  }

  touched.contacts.add(contactId);
  touched.threads.add(threadId);
  if (inserted) touched.inserted++;
}

/**
 * Fetch a UID/sequence range of envelopes and ingest them in one transaction.
 * When `cap` is set, stops after that many messages (next sync continues from
 * the highest UID seen) so an enormous backlog can't run unbounded.
 */
async function fetchRange(
  client: ImapFlow,
  account: AccountRow,
  mailbox: string,
  range: string,
  useUid: boolean,
  touched: Touched,
  cap?: number,
): Promise<{ minUid: number; maxUid: number; count: number; capped: boolean }> {
  const batch: FetchMessageObject[] = [];
  let capped = false;
  const query = envelopeQuery(account.imap_host);
  for await (const msg of client.fetch(range, query, { uid: useUid })) {
    batch.push(msg);
    if (cap && batch.length >= cap) {
      capped = true;
      break;
    }
  }
  let minUid = Infinity;
  let maxUid = 0;
  transaction(() => {
    for (const msg of batch) {
      ingestEnvelope(account, mailbox, msg, touched);
      if (msg.uid < minUid) minUid = msg.uid;
      if (msg.uid > maxUid) maxUid = msg.uid;
    }
  });
  // Second pass (outside the transaction — extra I/O): a DSN's real OUTCOME and its
  // "why" both live in the body, not the envelope. For each delivery-status report we
  // fetch the source and, ONLY on a genuine permanent failure (dsnIsFailure), flip the
  // sent message to "not delivered" with its reason. Success/relay/delay reports are
  // ignored — flagging those bounced was the "shows 'not delivered' even when delivered"
  // bug. Bounded — DSNs are rare — and the mailbox is still locked here.
  const dsns = batch.filter((m) => structureIsDsn(m.bodyStructure));
  for (const m of dsns) {
    const original =
      m.envelope?.inReplyTo ??
      refsFromHeaders(m.headers as Buffer | undefined).slice(-1)[0] ??
      null;
    if (!original) continue;
    try {
      const full = await client.fetchOne(String(m.uid), { source: true }, { uid: true });
      const raw = full && full.source ? full.source.toString("utf8") : "";
      if (!dsnIsFailure(raw)) continue; // delivered / relayed / delayed — not a bounce
      markBounced(account.id, original);
      const reason = parseBounceReason(raw);
      if (reason) setBounceReason(account.id, original, reason);
    } catch {
      // Best-effort: if we can't read the DSN body we can't confirm a failure, so leave
      // the sent message as-is rather than risk a false "not delivered".
    }
  }
  return { minUid: minUid === Infinity ? 0 : minUid, maxUid, count: batch.length, capped };
}

/**
 * Does this DSN report a genuine, permanent NON-delivery? A delivery-status report
 * announces a per-recipient outcome (RFC 3464 §2.3.3 `Action:` failed | delivered |
 * relayed | expanded | delayed). Only `failed` is a permanent bounce; delivered /
 * relayed / expanded are successes and `delayed` is a transient warning (the message
 * may still arrive) — so a message that WAS delivered must never be flagged "not
 * delivered". A multi-recipient DSN can mix outcomes, so any `failed` block counts.
 * We scan the raw bytes (robust across MIME structures); with no `Action:` at all
 * (non-compliant report) we fall back to a 5.x.x permanent `Status:`.
 */
function dsnIsFailure(raw: string): boolean {
  if (!raw) return false;
  if (/^Action:\s*failed\b/im.test(raw)) return true;
  if (/^Action:\s*(?:delivered|relayed|expanded|delayed)\b/im.test(raw)) return false;
  return /^Status:\s*5\.\d+\.\d+/im.test(raw);
}

/**
 * Pull a short, human failure reason out of a bounce's raw MIME. The DSN's
 * `message/delivery-status` part carries Diagnostic-Code / Status / Final-Recipient
 * verbatim, so we scan the raw bytes directly (robust across MIME structures)
 * rather than re-parsing the multipart tree. Returns null when nothing useful is
 * present (the UI then just shows "not delivered").
 */
function parseBounceReason(raw: string): string | null {
  if (!raw) return null;
  const diag = /^Diagnostic-Code:\s*(.+(?:\r?\n[ \t]+.+)*)/im.exec(raw);
  const status = /^Status:\s*(\d\.\d+\.\d+)/im.exec(raw);
  const recip = /^Final-Recipient:\s*[^;\r\n]*;\s*([^\r\n]+)/im.exec(raw);
  let reason = "";
  if (diag) {
    reason = diag[1].replace(/\s+/g, " ").trim();
    // Drop a leading type token like "smtp; " before the human text.
    const semi = reason.indexOf(";");
    if (semi >= 0 && semi <= 8) reason = reason.slice(semi + 1).trim();
  } else if (status) {
    reason = `Status ${status[1]}`;
  }
  if (!reason) return null;
  const who = recip ? recip[1].trim() : "";
  return (who ? `${who}: ${reason}` : reason).slice(0, 300);
}

/**
 * Re-check a recent UID window: pull just flags, push read/flag changes into the
 * cache, and delete rows whose UIDs no longer exist on the server (expunged).
 * Runs on incremental syncs only — the initial batch already has fresh flags.
 */
async function reconcileMailbox(
  client: ImapFlow,
  account: AccountRow,
  mailbox: string,
  touched: Touched,
): Promise<void> {
  const state = getSyncState(account.id, mailbox);
  if (!state || state.highest_uid <= 0) return;
  const low = Math.max(1, state.highest_uid - RECONCILE_WINDOW);

  const cached = getMessagesInRange(account.id, mailbox, low);
  if (cached.length === 0) return;
  const byUid = new Map<number, MessageRow>();
  for (const m of cached) byUid.set(m.imap_uid, m);

  // Gmail archives/un-archives by toggling the \Inbox LABEL in place (the UID
  // never changes), which INSERT OR IGNORE can't catch on re-sync — so re-read
  // labels here and reconcile in_inbox, keeping the Inbox/Archived split true to
  // the server over time. (Non-Gmail moves between folders, handled by the
  // windowed prune below + the Archive mailbox's own resync.)
  const gmail = isGmail(account.imap_host);
  const seenUids = new Set<number>();
  let maxSeenUid = 0;
  const updates: { uid: number; seen: boolean; flagged: boolean }[] = [];
  const inboxUpdates: { id: string; inInbox: boolean; threadId: string; contactId: string }[] = [];
  // Cached rows whose server copy carries \Draft — ghosts ingested before the
  // ingestEnvelope draft guard existed. Deleted below exactly like an expunge.
  const draftGhosts: MessageRow[] = [];
  for await (const msg of client.fetch(
    `${low}:*`,
    gmail ? { uid: true, flags: true, labels: true } : { uid: true, flags: true },
    { uid: true },
  )) {
    const flags = msg.flags ?? new Set<string>();
    seenUids.add(msg.uid);
    if (msg.uid > maxSeenUid) maxSeenUid = msg.uid;
    if (flags.has("\\Draft") || msg.labels?.has("\\Draft")) {
      const row = byUid.get(msg.uid);
      if (row) draftGhosts.push(row);
      continue;
    }
    updates.push({ uid: msg.uid, seen: flags.has("\\Seen"), flagged: flags.has("\\Flagged") });
    if (gmail) {
      const inInbox = !!msg.labels?.has("\\Inbox");
      const row = byUid.get(msg.uid);
      // Only received mail follows the server; our own sent messages keep the
      // conversation active until it's explicitly archived.
      if (row && row.direction === "in" && (row.in_inbox === 1) !== inInbox) {
        inboxUpdates.push({ id: row.id, inInbox, threadId: row.thread_id, contactId: row.contact_id });
      }
    }
  }

  // Full-mailbox expunge sweep: the windowed flag fetch above only sees the recent
  // RECONCILE_WINDOW UIDs, so a message deleted/moved on the server OUTSIDE that
  // window would linger forever as a ghost (wrong unread counts, stale "last
  // message"). A single UID SEARCH ALL returns just the live uid list (no bodies/
  // flags), and any cached uid absent from it is pruned — keeping the cache honest
  // to the real mailbox (the fidelity LAW) over the long tail. It's heavier than
  // the windowed fetch, so it's gated to DEEP_RECONCILE_INTERVAL_MS per mailbox.
  let serverUids: Set<number> | null = null;
  const ckey = `${account.id}:${mailbox}`;
  if (Date.now() - (lastDeepReconcile.get(ckey) ?? 0) > DEEP_RECONCILE_INTERVAL_MS) {
    try {
      const all = (await client.search({ all: true }, { uid: true })) || [];
      // SAFETY: an empty result while the mailbox clearly has messages is a
      // flaky/odd response — trusting it would prune EVERY cached row (a full
      // cache wipe). Only act on a non-empty result, or a genuinely empty mailbox.
      const exists = client.mailbox ? client.mailbox.exists : 0;
      if (all.length > 0 || exists === 0) {
        serverUids = new Set<number>(all);
        // Drafts never ingest (see the ingestEnvelope guard), so treat every
        // \Draft-flagged UID as absent — the sweep then prunes long-tail ghost
        // rows that were ingested before the guard existed.
        try {
          for (const u of (await client.search({ draft: true }, { uid: true })) || []) {
            serverUids.delete(u);
          }
        } catch {
          // SEARCH DRAFT unsupported — the windowed flag prune still covers recents.
        }
        lastDeepReconcile.set(ckey, Date.now()); // only after a trustworthy sweep
      }
    } catch {
      // SEARCH unsupported/failed — fall back to the windowed deletion only.
      serverUids = null;
    }
  }
  const fullStubs = serverUids ? getMailboxMessageStubs(account.id, mailbox) : [];

  transaction(() => {
    for (const u of updates) {
      if (updateMessageFlagsByUid(account.id, mailbox, u.uid, u.seen, u.flagged)) {
        const row = byUid.get(u.uid);
        if (row) {
          touched.threads.add(row.thread_id);
          touched.contacts.add(row.contact_id);
        }
      }
    }
    // Reconcile Gmail Inbox-membership changes made in another client.
    for (const u of inboxUpdates) {
      setMessageInbox(u.id, u.inInbox);
      touched.threads.add(u.threadId);
      touched.contacts.add(u.contactId);
    }
    // Purge draft ghosts: a cached row that is a DRAFT on the server was never a
    // sent message — drop it so it stops rendering as an outgoing bubble.
    for (const m of draftGhosts) {
      deleteMessageById(m.id);
      touched.threads.add(m.thread_id);
      touched.contacts.add(m.contact_id);
    }
    if (serverUids) {
      // Authoritative: prune every cached server message no longer on the server.
      for (const m of fullStubs) {
        if (!serverUids.has(m.imap_uid)) {
          deleteMessageById(m.id);
          touched.threads.add(m.thread_id);
          touched.contacts.add(m.contact_id);
        }
      }
    } else if (
      (client.mailbox ? client.mailbox.exists : 0) === 0 ||
      (seenUids.size > 0 && maxSeenUid >= state.highest_uid)
    ) {
      // Fallback: prune within the recent window we did fetch — but ONLY when the
      // mailbox is genuinely empty, OR the fetch demonstrably reached the TOP of the
      // window (its highest UID ≥ our newest cached UID). A non-empty `seenUids`
      // alone isn't enough: a connection that drops mid-stream after yielding the
      // first few `low:*` UIDs leaves a partial set that still passes `size > 0`,
      // and we'd then delete every newer cached row as "expunged" — silent data
      // loss on a flaky link. Requiring the stream to have reached the top means a
      // truncated response defers pruning to the authoritative deep sweep instead.
      for (const m of cached) {
        if (!seenUids.has(m.imap_uid)) {
          deleteMessageById(m.id);
          touched.threads.add(m.thread_id);
          touched.contacts.add(m.contact_id);
        }
      }
    }
  });
}

function recompute(touched: Touched): void {
  transaction(() => {
    for (const t of touched.threads) {
      recomputeThread(t);
      recomputeThreadParticipants(t);
    }
    for (const c of touched.contacts) recomputeContact(c);
  });
}

/**
 * Sync new mail (and run the initial recent-batch on first login).
 * Returns how many new messages were stored.
 */
export async function syncAccount(account: AccountRow, signal?: AbortSignal): Promise<number> {
  const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
  return withAccountLock(account.id, async () => {
    try {
      await withPooledClient(account, async (client) => {
        const mailboxes = await pickSyncMailboxes(client, account.imap_host, account.id);

        for (const mailbox of mailboxes) {
          const lock = await client.getMailboxLock(mailbox);
          try {
            const mb = client.mailbox;
            if (!mb || mb.exists === 0) continue;
            const state = getSyncState(account.id, mailbox);

            // UID space changed (or first run) → do an initial recent batch.
            const validityChanged =
              state &&
              state.uid_validity !== null &&
              state.uid_validity !== Number(mb.uidValidity);

            if (!state || validityChanged) {
              // A UIDVALIDITY rollover invalidates every stored UID for this
              // mailbox — drop the stale rows before re-pulling, or later body/
              // flag fetches by UID would hit the wrong messages.
              if (validityChanged) {
                transaction(() => deleteMailboxMessages(account.id, mailbox));
              }
              const start = Math.max(1, mb.exists - INITIAL_BATCH + 1);
              const { minUid, maxUid } = await fetchRange(
                client,
                account,
                mailbox,
                `${start}:${mb.exists}`,
                false,
                touched,
              );
              upsertSyncState({
                accountId: account.id,
                mailbox,
                uidValidity: Number(mb.uidValidity),
                highestUid: maxUid,
                oldestUid: minUid || null,
                fullyBackfilled: start <= 1,
              });
            } else {
              // Fetch everything above what we've already seen, capped so a huge
              // backlog stops after NEW_FETCH_CAP and the next sync continues.
              const from = state.highest_uid + 1;
              const { maxUid } = await fetchRange(
                client,
                account,
                mailbox,
                `${from}:*`,
                true,
                touched,
                NEW_FETCH_CAP,
              );
              upsertSyncState({
                accountId: account.id,
                mailbox,
                uidValidity: Number(mb.uidValidity),
                highestUid: Math.max(maxUid, state.highest_uid),
                oldestUid: state.oldest_uid,
                fullyBackfilled: state.fully_backfilled === 1,
              });
              // Refresh read/flag state and prune expunged messages.
              await reconcileMailbox(client, account, mailbox, touched);
            }
          } finally {
            lock.release();
          }
        }
      }, signal);
      markAccountSynced(account.id);
      return touched.inserted;
    } catch (err) {
      // Flag the transient failure for the UI, but never clobber an admin-gated
      // state, and (critically) keep the account USABLE — 'error' is not an auth
      // gate, so the next sync can still run and clear it. See isAccountUsable.
      markAccountSyncError(account.id);
      throw err;
    } finally {
      // Fold whatever we DID ingest into the aggregates even on a PARTIAL failure
      // (a mailbox threw mid-loop), so counts/snippets never stay stale until the
      // next clean sync. Idempotent (recompute derives from COUNT), so safe to run
      // on both the success and error paths.
      try {
        recompute(touched);
      } catch (e) {
        console.error("[sync] recompute failed:", e);
      }
    }
  });
}

/**
 * Pull an older window of messages (the "load older conversations" action).
 * Returns how many additional messages were stored and whether the mailboxes
 * are now fully backfilled (so the UI can distinguish "empty window, try again"
 * from "truly no more history").
 */
export async function backfillAccount(
  account: AccountRow,
  signal?: AbortSignal,
): Promise<{ inserted: number; done: boolean }> {
  const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
  return withAccountLock(account.id, async () => {
    let done = false;
    await withPooledClient(account, async (client) => {
      const mailboxes = await pickSyncMailboxes(client, account.imap_host, account.id);

      for (const mailbox of mailboxes) {
        const state = getSyncState(account.id, mailbox);
        if (!state || state.fully_backfilled === 1) continue;
        const oldest = state.oldest_uid ?? 1;
        if (oldest <= 1) continue;

        const lock = await client.getMailboxLock(mailbox);
        try {
          const start = Math.max(1, oldest - BACKFILL_WINDOW);
          await fetchRange(client, account, mailbox, `${start}:${oldest - 1}`, true, touched);
          upsertSyncState({
            accountId: account.id,
            mailbox,
            uidValidity: state.uid_validity,
            highestUid: state.highest_uid,
            oldestUid: start,
            fullyBackfilled: start <= 1,
          });
        } finally {
          lock.release();
        }
      }
      recompute(touched);

      // Done only when every syncable mailbox has reached the bottom (UID 1).
      done = mailboxes.every((mailbox) => {
        const s = getSyncState(account.id, mailbox);
        return !s || s.fully_backfilled === 1 || (s.oldest_uid ?? 1) <= 1;
      });
    }, signal);
    return { inserted: touched.inserted, done };
  });
}

/**
 * Server-side mailbox search: run an IMAP SEARCH across subject/from/to/body for
 * `query`, then ingest the freshest matches not already cached — so messages that
 * were never synced become real, openable rows in the local cache. Paging is
 * free: already-imported UIDs are skipped, so a repeat call pulls the next older
 * batch. `max` bounds how many to import per call; `more` says matches remain.
 */
export async function searchAndImport(
  account: AccountRow,
  query: string,
  max = 40,
  signal?: AbortSignal,
): Promise<{ imported: number; more: boolean }> {
  const q = query.trim();
  if (q.length < 2) return { imported: 0, more: false };
  return withAccountLock(account.id, async () => {
    const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
    let imported = 0;
    let more = false;
    await withPooledClient(account, async (client) => {
      const mailboxes = await pickSyncMailboxes(client, account.imap_host, account.id);
      for (const mailbox of mailboxes) {
        if (imported >= max) {
          more = true;
          break;
        }
        const lock = await client.getMailboxLock(mailbox);
        try {
          const mb = client.mailbox;
          if (!mb || mb.exists === 0) continue;
          let uids: number[] = [];
          try {
            uids =
              (await client.search(
                { or: [{ subject: q }, { from: q }, { to: q }, { body: q }] },
                { uid: true },
              )) || [];
          } catch {
            // Some servers reject a full-text BODY search — drop it and retry.
            uids =
              (await client.search(
                { or: [{ subject: q }, { from: q }, { to: q }] },
                { uid: true },
              )) || [];
          }
          if (!uids.length) continue;
          const known = new Set(listMailboxUids(account.id, mailbox));
          const fresh = uids.filter((u) => !known.has(u)).sort((a, b) => b - a);
          if (!fresh.length) continue;
          const take = fresh.slice(0, max - imported);
          if (fresh.length > take.length) more = true;
          await fetchRange(client, account, mailbox, take.join(","), true, touched);
          imported += take.length;
        } finally {
          lock.release();
        }
      }
      recompute(touched);
    }, signal);
    // Report rows actually inserted (cross-mailbox Message-ID dedup may drop a
    // few fetched ones), while paging above stays keyed off what we fetched.
    return { imported: touched.inserted, more };
  });
}

/**
 * Toggle a message's star/flag: update the cache immediately and, for a
 * server-backed message, propagate \Flagged to IMAP (best-effort).
 */
export async function setMessageFlag(
  account: AccountRow,
  messageId: string,
  flagged: boolean,
): Promise<void> {
  const msg = getMessage(account.id, messageId);
  if (!msg) throw new Error("הודעה לא נמצאה");
  transaction(() => setMessageFlaggedLocal(account.id, messageId, flagged));

  if (msg.imap_uid > 0) {
    try {
      await withAccountLock(account.id, async () => {
        await withPooledClient(account, async (client) => {
          const lock = await client.getMailboxLock(msg.mailbox);
          try {
            const uid = String(msg.imap_uid);
            if (flagged) await client.messageFlagsAdd(uid, ["\\Flagged"], { uid: true });
            else await client.messageFlagsRemove(uid, ["\\Flagged"], { uid: true });
          } finally {
            lock.release();
          }
        });
      });
    } catch {
      // Non-fatal: the local flag is already set; the next reconcile may diverge.
    }
  }
}

/**
 * Best-effort mirror of \Seen changes to IMAP, grouped by mailbox. Never throws:
 * the local cache is already authoritative for the UI, so a divergence (offline,
 * a transient error) is simply healed by the next reconcile.
 */
async function propagateSeen(
  account: AccountRow,
  adds: { mailbox: string; uid: number }[],
  removes: { mailbox: string; uid: number }[],
): Promise<void> {
  if (adds.length === 0 && removes.length === 0) return;
  try {
    await withAccountLock(account.id, async () => {
      await withPooledClient(account, async (client) => {
        const mailboxes = new Set<string>();
        for (const a of adds) mailboxes.add(a.mailbox);
        for (const r of removes) mailboxes.add(r.mailbox);
        for (const mailbox of mailboxes) {
          const lock = await client.getMailboxLock(mailbox);
          try {
            const addUids = adds.filter((x) => x.mailbox === mailbox).map((x) => x.uid);
            const remUids = removes.filter((x) => x.mailbox === mailbox).map((x) => x.uid);
            if (addUids.length)
              await client.messageFlagsAdd(addUids, ["\\Seen"], { uid: true }).catch(() => {});
            if (remUids.length)
              await client.messageFlagsRemove(remUids, ["\\Seen"], { uid: true }).catch(() => {});
          } finally {
            lock.release();
          }
        }
      });
    });
  } catch {
    // Non-fatal: local state already reflects the change; next reconcile heals.
  }
}

/**
 * Mark a thread (topic or group) read/unread and mirror \Seen to IMAP.
 *  - read=true: clear every unseen message (add \Seen on the server).
 *  - read=false ("mark as unread"): clear \Seen on just the latest INCOMING
 *    message — one faithful reminder dot, never an invented count.
 */
export async function setThreadSeen(
  account: AccountRow,
  threadId: string,
  read: boolean,
): Promise<void> {
  if (!getThread(account.id, threadId)) throw new Error("שרשור לא נמצא");

  const adds: { mailbox: string; uid: number }[] = [];
  const removes: { mailbox: string; uid: number }[] = [];

  if (read) {
    const unseen = getUnseenThreadMessages(account.id, threadId);
    for (const m of unseen) adds.push({ mailbox: m.mailbox, uid: m.imap_uid });
    transaction(() => {
      markThreadRead(account.id, threadId);
      recomputeThread(threadId);
      const t = getThread(account.id, threadId);
      if (t) recomputeContact(t.contact_id);
    });
  } else {
    const target = markThreadUnread(account.id, threadId);
    if (target && target.imap_uid > 0) {
      removes.push({ mailbox: target.mailbox, uid: target.imap_uid });
    }
    transaction(() => {
      recomputeThread(threadId);
      const t = getThread(account.id, threadId);
      if (t) recomputeContact(t.contact_id);
    });
  }

  await propagateSeen(account, adds, removes);
}

/**
 * Mark a contact's 1:1 chat read/unread (every direct topic), mirroring \Seen to
 * IMAP. Same single-dot semantics for "unread" as setThreadSeen, but scoped to
 * the latest incoming message across the contact's non-group threads.
 */
export async function setContactSeen(
  account: AccountRow,
  contactId: string,
  read: boolean,
): Promise<void> {
  const adds: { mailbox: string; uid: number }[] = [];
  const removes: { mailbox: string; uid: number }[] = [];

  if (read) {
    const unseen = getUnseenContactMessages(account.id, contactId);
    for (const m of unseen) adds.push({ mailbox: m.mailbox, uid: m.imap_uid });
    const threads = listThreadsByContact(account.id, contactId);
    transaction(() => {
      markContactRead(account.id, contactId);
      for (const t of threads) recomputeThread(t.id);
      recomputeContact(contactId);
    });
  } else {
    const target = markContactUnread(account.id, contactId);
    if (target && target.imap_uid > 0) {
      removes.push({ mailbox: target.mailbox, uid: target.imap_uid });
    }
    transaction(() => {
      if (target) recomputeThread(target.thread_id);
      recomputeContact(contactId);
    });
  }

  await propagateSeen(account, adds, removes);
}

// Where "delete for me" sends a message: the mailbox's Trash, found by IMAP
// special-use (\Trash) with name-based fallbacks (Gmail's "[Gmail]/Trash", etc).
async function findTrashMailbox(client: ImapFlow): Promise<string | null> {
  const list = await client.list();
  const special = list.find((m) => m.specialUse === "\\Trash")?.path;
  if (special) return special;
  return list.find((m) => /trash|bin|deleted/i.test(m.path))?.path ?? null;
}

// The Spam/Junk mailbox, by IMAP special-use (\Junk) with name fallbacks
// (Gmail's "[Gmail]/Spam", generic "Junk"/"Bulk Mail").
async function findJunkMailbox(client: ImapFlow): Promise<string | null> {
  const list = await client.list();
  const special = list.find((m) => m.specialUse === "\\Junk")?.path;
  if (special) return special;
  return list.find((m) => /junk|spam|bulk/i.test(m.path))?.path ?? null;
}

export interface FolderMessageItem {
  uid: number;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  date: number;
  seen: boolean;
  senderType: SenderType;
}

/**
 * A live, read-only glimpse into a raw mail folder (Spam / Trash): fetch the most
 * recent `max` envelopes straight from the server, newest first. Deliberately NOT
 * cached or threaded — these aren't conversations, just the real folder contents
 * (the fidelity LAW: show the actual mailbox). `supported:false` means the server
 * exposes no such folder, so the UI can say so rather than imply "empty".
 */
export async function listFolderMessages(
  account: AccountRow,
  kind: "spam" | "trash",
  max = 60,
): Promise<{ supported: boolean; messages: FolderMessageItem[] }> {
  return withAccountLock(account.id, async () => {
    return withPooledClient(account, async (client) => {
      const mailbox =
        kind === "trash" ? await findTrashMailbox(client) : await findJunkMailbox(client);
      if (!mailbox) return { supported: false, messages: [] };
      const lock = await client.getMailboxLock(mailbox);
      try {
        const mb = client.mailbox;
        if (!mb || mb.exists === 0) return { supported: true, messages: [] };
        const start = Math.max(1, mb.exists - max + 1);
        const items: FolderMessageItem[] = [];
        for await (const msg of client.fetch(
          `${start}:${mb.exists}`,
          {
            uid: true,
            envelope: true,
            flags: true,
            internalDate: true,
            // The same signals the inbox classifier uses, so the folder's tabs
            // (people / channels / bots) read identically to the main list.
            headers: ["list-id", "list-unsubscribe", "auto-submitted", "precedence"],
          },
          { uid: false },
        )) {
          const env = msg.envelope;
          const from = toAddrs(env?.from)[0] ?? null;
          const flags = msg.flags ?? new Set<string>();
          const fromEmail = from?.address ? normalizeEmail(from.address) : null;
          const hdrs = parseHeaderBlock(msg.headers as Buffer | undefined);
          items.push({
            uid: msg.uid,
            subject: env?.subject ?? null,
            fromName: from?.name ?? null,
            fromEmail,
            // Order/show this live Spam/Trash peek by the server's real receive
            // time (INTERNALDATE), not the sender's Date: header — forged spam
            // clocks are the worst offenders for landing in the wrong slot.
            date: new Date(msg.internalDate ?? env?.date ?? Date.now()).getTime(),
            seen: flags.has("\\Seen"),
            senderType: classifySender({
              fromEmail,
              listId: hdrs.get("list-id") ?? null,
              listUnsubscribe: hdrs.get("list-unsubscribe") ?? null,
              autoSubmitted: hdrs.get("auto-submitted") ?? null,
              precedence: hdrs.get("precedence") ?? null,
            }),
          });
        }
        items.sort((a, b) => b.date - a.date);
        return { supported: true, messages: items };
      } finally {
        lock.release();
      }
    });
  });
}

export interface FolderMessageBody {
  uid: number;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  to: Addr[];
  date: number;
  html: string | null;
  // The full original HTML sanitized in fidelity mode — for the "show original"
  // sandboxed-iframe view (the designer's real layout).
  sourceHtml: string | null;
  text: string | null;
}

/**
 * Read one message in a raw folder (Spam / Trash) by UID: fetch its full source
 * live, parse it, and return a safe-to-render body (HTML server-sanitized with
 * remote images held back — important for spam tracking pixels). Not cached; this
 * is a read-only peek, so attachments / cid-images aren't resolved.
 */
export async function readFolderMessage(
  account: AccountRow,
  kind: "spam" | "trash",
  uid: number,
): Promise<FolderMessageBody | null> {
  return withAccountLock(account.id, async () => {
    return withPooledClient(account, async (client) => {
      const mailbox =
        kind === "trash" ? await findTrashMailbox(client) : await findJunkMailbox(client);
      if (!mailbox) return null;
      const lock = await client.getMailboxLock(mailbox);
      try {
        // Fetch the cheap metadata first so we can refuse to pull a pathologically
        // large raw message (source + simpleParser ~double it in RAM) into the
        // shared relay. Above the ceiling we return the headers with a placeholder
        // body instead of OOM-ing / stalling the event loop.
        const MAX_RENDER_BYTES = 30 * 1024 * 1024;
        const meta = await client.fetchOne(
          String(uid),
          { uid: true, envelope: true, size: true, internalDate: true },
          { uid: true },
        );
        if (!meta) return null;
        const env = meta.envelope;
        if (typeof meta.size === "number" && meta.size > MAX_RENDER_BYTES) {
          const from0 = toAddrs(env?.from)[0] ?? null;
          const placeholder = "[ההודעה גדולה מדי להצגה באפליקציה]";
          return {
            uid,
            subject: env?.subject ?? null,
            fromName: from0?.name ?? null,
            fromEmail: from0?.address ? normalizeEmail(from0.address) : null,
            to: toAddrs(env?.to),
            date: new Date(env?.date ?? meta.internalDate ?? Date.now()).getTime(),
            html: null,
            sourceHtml: null,
            text: placeholder,
          };
        }
        const full = await client.fetchOne(
          String(uid),
          { uid: true, source: true },
          { uid: true },
        );
        if (!full || !full.source) return null;
        const parsed = await parseMail(full.source);
        const from = toAddrs(env?.from)[0] ?? null;
        const rawHtml = typeof parsed.html === "string" ? parsed.html : null;
        const text = parsed.text ?? (rawHtml ? htmlToText(rawHtml) : "");
        const html = rawHtml ? sanitizeEmailHtml(rawHtml, { blockRemoteImages: true }) || null : null;
        const sourceHtml = rawHtml
          ? sanitizeEmailHtml(rawHtml, { blockRemoteImages: true, fidelity: true }) || null
          : null;
        return {
          uid,
          subject: env?.subject ?? parsed.subject ?? null,
          fromName: from?.name ?? null,
          fromEmail: from?.address ? normalizeEmail(from.address) : null,
          to: toAddrs(env?.to),
          date: new Date(env?.date ?? meta.internalDate ?? Date.now()).getTime(),
          html,
          sourceHtml,
          text: text || null,
        };
      } finally {
        lock.release();
      }
    });
  });
}

/**
 * Act on a single message in a raw folder (Spam / Trash) by UID — faithful IMAP
 * moves, never a fake:
 *  - "inbox": move it into the real Inbox (un-junk / restore). The next sync picks
 *    it up as a normal conversation.
 *  - "delete": from Spam → move to Trash (still recoverable); from Trash → a hard
 *    \Deleted + expunge (gone for good).
 */
export async function actOnFolderMessage(
  account: AccountRow,
  kind: "spam" | "trash",
  uid: number,
  action: "inbox" | "delete",
): Promise<void> {
  return withAccountLock(account.id, async () => {
    return withPooledClient(account, async (client) => {
      const mailbox =
        kind === "trash" ? await findTrashMailbox(client) : await findJunkMailbox(client);
      if (!mailbox) throw new Error("התיקייה לא נמצאה בשרת");
      // Resolve the Trash destination BEFORE taking the source lock (LIST needs no
      // open mailbox, and some servers dislike LIST while a mailbox is selected).
      const trash = action === "delete" && kind === "spam" ? await findTrashMailbox(client) : null;
      const lock = await client.getMailboxLock(mailbox);
      try {
        const seq = String(uid);
        if (action === "inbox") {
          await client.messageMove(seq, "INBOX", { uid: true });
        } else if (kind === "spam" && trash && trash !== mailbox) {
          await client.messageMove(seq, trash, { uid: true });
        } else {
          await client.messageDelete(seq, { uid: true });
        }
      } finally {
        lock.release();
      }
    });
  });
}

/**
 * Locate live server copies by RFC Message-ID — for the delete path when our
 * cached row is a not-yet-adopted local mirror (imap_uid 0). The real copy of a
 * message you sent still sits in Sent / All-Mail, so we HEADER-search the sync
 * mailboxes for its Message-ID and report where it lives, so it too can be moved
 * to Trash (otherwise "my own deleted messages" never reach the real Trash).
 * Best-effort: a server that rejects HEADER search simply yields no hit.
 */
async function locateServerCopies(
  client: ImapFlow,
  account: AccountRow,
  messageIds: (string | null)[],
): Promise<Map<string, { mailbox: string; uid: number }>> {
  const found = new Map<string, { mailbox: string; uid: number }>();
  const wanted = [...new Set(messageIds.filter((m): m is string => !!m))];
  if (wanted.length === 0) return found;
  const mailboxes = await pickSyncMailboxes(client, account.imap_host, account.id);
  for (const mailbox of mailboxes) {
    if (found.size === wanted.length) break;
    let lock: Awaited<ReturnType<typeof client.getMailboxLock>>;
    try {
      lock = await client.getMailboxLock(mailbox);
    } catch {
      continue; // mailbox vanished / can't open — try the next
    }
    try {
      for (const mid of wanted) {
        if (found.has(mid)) continue;
        const res = await client
          .search({ header: { "message-id": mid } }, { uid: true })
          .catch(() => false as const);
        const uids = Array.isArray(res) ? res : [];
        // Newest match (highest uid) is the canonical copy in this mailbox.
        if (uids.length) found.set(mid, { mailbox, uid: uids[uids.length - 1] });
      }
    } finally {
      lock.release();
    }
  }
  return found;
}

/**
 * "Delete for me": remove a message from the user's OWN mailbox. We move it to
 * Trash (recoverable) when the server exposes one, else fall back to a hard
 * \Deleted + expunge. The recipient's copy is untouched — email can't retract a
 * delivered message, so this never pretends to delete it for everyone.
 *
 * The server-side move runs BEFORE we drop the local row (unlike the flag path):
 * if it failed and we'd dropped it anyway, the next reconcile would just re-import
 * the message from the server and it would reappear.
 */
export async function deleteMessage(account: AccountRow, messageId: string): Promise<void> {
  const msg = getMessage(account.id, messageId);
  if (!msg) throw new Error("הודעה לא נמצאה");

  // Either we already know the server UID, or (for a not-yet-adopted local mirror)
  // we have a Message-ID to find the real copy by — so own sent mail reaches Trash.
  if (msg.imap_uid > 0 || msg.message_id) {
    await withAccountLock(account.id, async () => {
      await withPooledClient(account, async (client) => {
        const trash = await findTrashMailbox(client);
        let target: { mailbox: string; uid: number } | null =
          msg.imap_uid > 0 ? { mailbox: msg.mailbox, uid: msg.imap_uid } : null;
        if (!target && msg.message_id) {
          target = (await locateServerCopies(client, account, [msg.message_id])).get(msg.message_id) ?? null;
        }
        if (target) {
          const lock = await client.getMailboxLock(target.mailbox);
          try {
            const uid = String(target.uid);
            if (trash && trash !== target.mailbox) {
              await client.messageMove(uid, trash, { uid: true });
            } else {
              await client.messageDelete(uid, { uid: true });
            }
          } finally {
            lock.release();
          }
        }
      });
    });
  }

  transaction(() => {
    // Tombstone the Message-ID first, so even if the same message is later
    // re-seen on the server (a UIDVALIDITY rollover, a restore) it stays gone.
    tombstoneMessageIds(account.id, [msg.message_id]);
    deleteMessageById(msg.id);
    recomputeThread(msg.thread_id);
    recomputeContact(msg.contact_id);
  });
}

/**
 * Best-effort: move a set of THIS account's messages to Trash on the server,
 * grouped by source mailbox (one UID-set MOVE per mailbox — efficient even for a
 * contact with thousands of messages). Never throws: a delete must still clear
 * the local cache even when the server move can't be made (offline, no Trash).
 */
async function moveStubsToTrash(account: AccountRow, stubs: DeletableMessage[]): Promise<void> {
  const byMailbox = new Map<string, number[]>();
  // Local mirrors (uid 0) have no known server UID yet — collect their Message-IDs
  // so we can find the real Sent/All-Mail copies and trash those too.
  const unadopted: (string | null)[] = [];
  for (const s of stubs) {
    if (s.imap_uid <= 0) {
      unadopted.push(s.message_id);
      continue;
    }
    const arr = byMailbox.get(s.mailbox) ?? [];
    arr.push(s.imap_uid);
    byMailbox.set(s.mailbox, arr);
  }
  if (byMailbox.size === 0 && unadopted.every((m) => !m)) return;
  await withAccountLock(account.id, async () => {
    await withPooledClient(account, async (client) => {
      const trash = await findTrashMailbox(client);
      // Fold any not-yet-adopted local mirrors into the move set by locating their
      // real server copies via Message-ID (Sent / All-Mail — never Trash).
      const located = await locateServerCopies(client, account, unadopted);
      for (const { mailbox, uid } of located.values()) {
        const arr = byMailbox.get(mailbox) ?? [];
        arr.push(uid);
        byMailbox.set(mailbox, arr);
      }
      for (const [mailbox, uids] of byMailbox) {
        const lock = await client.getMailboxLock(mailbox);
        try {
          const seq = uids.join(",");
          if (trash && trash !== mailbox) {
            await client.messageMove(seq, trash, { uid: true });
          } else {
            await client.messageDelete(seq, { uid: true });
          }
        } catch {
          // Leave these server-side; the local cache is still cleared below.
        } finally {
          lock.release();
        }
      }
    });
  });
}

/**
 * Delete a whole topic OR a whole group (both are just threads): move every
 * server copy to Trash, then purge the thread from the cache (tombstoning its
 * messages so a re-sync can't resurrect them). The other side keeps its copy.
 */
export async function deleteThread(account: AccountRow, threadId: string): Promise<void> {
  const stubs = getThreadMessageStubs(account.id, threadId);
  await moveStubsToTrash(account, stubs).catch(() => {});
  deleteThreadCache(account.id, threadId);
}

// ── Archive: move a conversation in/out of the real Inbox (server-truth) ──────
// The email-native archive: out of the Inbox but kept in All-Mail/Archive, so it
// reflects across every client. Gmail flips the \Inbox label in place (UID stays
// put); other providers MOVE between INBOX and the Archive folder (the MOVE
// remaps UIDs, adopted from the COPYUID result). Best-effort on the wire; the
// local in_inbox is always reconciled so the UI stays consistent.

async function findArchiveMailbox(client: ImapFlow): Promise<string | null> {
  const list = await client.list();
  const special = list.find((m) => m.specialUse === "\\Archive")?.path;
  if (special) return special;
  return list.find((m) => /^archive$|all mail/i.test(m.path))?.path ?? null;
}

/** Apply an Inbox in/out change to a conversation's messages, on the server and
 *  in the cache. `toInbox=false` archives, `true` restores. */
async function applyInboxChange(
  account: AccountRow,
  stubs: InboxStub[],
  toInbox: boolean,
): Promise<void> {
  // Archiving pushes out whatever is currently in the Inbox; restoring pulls back
  // the received mail (a conversation's Inbox-relevant messages). A sent-only
  // thread (no received mail) restores all of its messages, so a composed-then-
  // archived chat can still come back.
  let targets: InboxStub[];
  if (!toInbox) {
    targets = stubs.filter((s) => s.in_inbox === 1);
  } else {
    const received = stubs.filter((s) => s.direction === "in" && s.in_inbox === 0);
    targets = received.length ? received : stubs.filter((s) => s.in_inbox === 0);
  }
  if (targets.length === 0) return;

  const gmail = isGmail(account.imap_host);
  try {
    await withAccountLock(account.id, async () => {
      await withPooledClient(account, async (client) => {
        // Group the movable messages (uid > 0) by their current mailbox.
        const byMailbox = new Map<string, InboxStub[]>();
        for (const s of targets) {
          if (s.imap_uid <= 0) continue; // local-only sent mirror — nothing on the server
          const arr = byMailbox.get(s.mailbox) ?? [];
          arr.push(s);
          byMailbox.set(s.mailbox, arr);
        }

        if (gmail) {
          // One label flip; UID + mailbox stay put, so just reconcile in_inbox.
          for (const [mailbox, group] of byMailbox) {
            const uids = group.map((s) => s.imap_uid).join(",");
            const lock = await client.getMailboxLock(mailbox);
            try {
              if (toInbox) {
                await client.messageFlagsAdd(uids, ["\\Inbox"], { uid: true, useLabels: true });
              } else {
                await client.messageFlagsRemove(uids, ["\\Inbox"], { uid: true, useLabels: true });
              }
            } catch {
              /* leave server as-is; the local reconcile below keeps the UI right */
            } finally {
              lock.release();
            }
          }
        } else {
          // Folder move INBOX <-> Archive; adopt the remapped UIDs from COPYUID.
          const dest = toInbox ? "INBOX" : ((await findArchiveMailbox(client)) ?? "Archive");
          for (const [mailbox, group] of byMailbox) {
            if (mailbox === dest) continue; // already where it should be
            const lock = await client.getMailboxLock(mailbox);
            try {
              const uids = group.map((s) => s.imap_uid).join(",");
              const res = await client.messageMove(uids, dest, { uid: true });
              const uidMap = res
                ? (res as { uidMap?: Map<number, number> }).uidMap
                : undefined;
              for (const s of group) {
                setMessageInbox(s.id, toInbox, {
                  mailbox: dest,
                  imapUid: uidMap?.get(s.imap_uid) ?? 0,
                });
              }
            } catch {
              /* leave server as-is; the local reconcile below keeps the UI right */
            } finally {
              lock.release();
            }
          }
        }
      });
    });
  } catch {
    /* offline / connect failure — still flip locally so the UI is consistent */
  }

  // Guarantee the in_inbox bit for every target (Gmail, sent mirrors, and any
  // server op that silently failed). Non-Gmail moves already relocated their rows.
  transaction(() => {
    for (const s of targets) setMessageInbox(s.id, toInbox);
  });
}

/** Archive (toInbox=false) or restore (true) a whole conversation/group. */
export async function setThreadInbox(
  account: AccountRow,
  threadId: string,
  toInbox: boolean,
): Promise<void> {
  await applyInboxChange(account, getThreadInboxStubs(account.id, threadId), toInbox);
  transaction(() => recomputeThread(threadId));
}

/** Archive/restore a 1:1 contact's conversation (all their direct messages). */
export async function setContactInbox(
  account: AccountRow,
  contactId: string,
  toInbox: boolean,
): Promise<void> {
  await applyInboxChange(account, getContactInboxStubs(account.id, contactId), toInbox);
  transaction(() => recomputeContact(contactId));
}

/**
 * Delete a whole contact: move every direct (1:1) message with them to Trash,
 * then purge the contact and all those topics from the cache. Group chats they
 * merely take part in are untouched — those aren't the user's alone to delete.
 */
export async function deleteContact(account: AccountRow, contactId: string): Promise<void> {
  const stubs = getContactDirectMessageStubs(account.id, contactId);
  await moveStubsToTrash(account, stubs).catch(() => {});
  deleteContactCache(account.id, contactId);
}

/**
 * Open a thread: lazily download any missing bodies, mark its messages read
 * (locally and, best-effort, on the server via \Seen), and refresh aggregates.
 * Returns how many bodies were fetched and whether the body fetch failed.
 */
export async function openThread(
  account: AccountRow,
  threadId: string,
  opts: { markRead?: boolean } = {},
  signal?: AbortSignal,
): Promise<{ bodiesFetched: number; bodiesError: boolean }> {
  // markRead is DELIBERATELY decoupled from the body fetch. Opening a chat fires an
  // async body load; if the user backs out mid-load to another chat, that request
  // still finishes server-side — so marking read / sending the MDN as a side-effect
  // of the fetch would falsely confirm a message the user never actually saw. The
  // caller therefore fetches bodies first (markRead=false) and only re-calls with
  // markRead=true once the load resolved AND it's still on this thread.
  const markRead = opts.markRead === true;
  const missing = getMessagesMissingBody(account.id, threadId);
  const unseen = markRead ? getUnseenThreadMessages(account.id, threadId) : [];
  let bodiesFetched = 0;
  let bodiesError = false;
  // `source: true` pulls the ENTIRE raw RFC822 message into a Buffer and
  // simpleParser roughly doubles it in memory, so a single pathologically large
  // message (a 200 MB attachment is within many providers' limits) would OOM or
  // stall the shared relay event loop. Above this ceiling we keep a placeholder
  // body instead of downloading + parsing the source.
  const MAX_RENDER_BYTES = 30 * 1024 * 1024;

  if (missing.length > 0 || unseen.length > 0) {
    try {
      await withAccountLock(account.id, async () => {
        await withPooledClient(account, async (client) => {
          const mailboxes = new Set<string>();
          for (const m of missing) mailboxes.add(m.mailbox);
          for (const m of unseen) mailboxes.add(m.mailbox);

          for (const mailbox of mailboxes) {
            const lock = await client.getMailboxLock(mailbox);
            try {
              // This mailbox's missing-body messages, indexed by UID so the two
              // streaming fetches below can map each result back to its row. Only
              // server-backed rows (imap_uid > 0) — a uid 0 (an un-adopted local
              // mirror) can't be fetched AND, joined into a UID set, would make the
              // whole batched fetch command fail. The old per-message fetchOne("0")
              // simply returned nothing; the batch must exclude it explicitly.
              const mine = missing.filter((x) => x.mailbox === mailbox && x.imap_uid > 0);
              const byUid = new Map<number, MessageRow>();
              for (const m of mine) byUid.set(m.imap_uid, m);
              const uidList = mine.map((m) => m.imap_uid);

              // Pass 1 — sizes in ONE streaming command (was a probe round-trip per
              // message), used only to enforce the render ceiling. A UID that doesn't
              // come back (vanished / no size) is left for the source fetch, exactly
              // as the old per-message probe fell through when it returned nothing.
              const tooBig = new Set<number>();
              // Use the size captured at envelope sync (no round-trip). Only rows
              // synced before rfc822_size existed (NULL) need a size FETCH to keep the
              // render ceiling honest.
              const unknownSize: number[] = [];
              for (const m of mine) {
                if (typeof m.rfc822_size === "number" && m.rfc822_size > 0) {
                  if (m.rfc822_size > MAX_RENDER_BYTES) tooBig.add(m.imap_uid);
                } else {
                  unknownSize.push(m.imap_uid);
                }
              }
              if (unknownSize.length) {
                for await (const info of client.fetch(
                  unknownSize.join(","),
                  { uid: true, size: true },
                  { uid: true },
                )) {
                  if (typeof info.size === "number" && info.size > MAX_RENDER_BYTES) {
                    tooBig.add(info.uid);
                  }
                }
              }
              // Persist a placeholder for the oversized ones so we never download
              // their raw source and don't re-probe them on the next open.
              for (const uid of tooBig) {
                const m = byUid.get(uid);
                if (!m) continue;
                const placeholder = "[ההודעה גדולה מדי להצגה באפליקציה]";
                setMessageBody(m.id, placeholder, null, makeSnippet(placeholder), null, false, null);
                bodiesFetched++;
              }

              // Pass 2 — full source for the rest in ONE streaming command (was N
              // sequential fetchOne calls; this removes the per-message round-trip
              // latency that dominates over the browser→relay→IMAP hops). Each message
              // is processed EXACTLY as before: same parseMail (charset repair) and the
              // same simpleParser attachment indexing the lazy attachment fetch relies on.
              const renderUids = uidList.filter((u) => !tooBig.has(u));
              const sourceStream = renderUids.length
                ? client.fetch(renderUids.join(","), { uid: true, source: true }, { uid: true })
                : [];
              for await (const full of sourceStream) {
                const m = byUid.get(full.uid);
                if (!m || !full.source) continue;
                const parsed = await parseMail(full.source);
                const text = parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "");
                // Blank html counts as NO html (a fetch that ended just inside the
                // html part yields ""), so the row is stored as the plain-text mail
                // it currently is — and stays eligible for the self-heal re-fetch
                // rather than looking "rich but empty" to every reader downstream.
                const html =
                  typeof parsed.html === "string" && parsed.html.trim() ? parsed.html : null;

                // Persist attachment parts: metadata on the message row (for
                // display + cid lookup) and the blob in the attachments table.
                const parts = parsed.attachments ?? [];
                const metas: AttachmentMeta[] = [];
                let calendarJson: string | null = null;
                for (let i = 0; i < parts.length; i++) {
                  const a = parts[i];
                  // A text/calendar part MAY be a meeting invite — parsed into
                  // an RSVP card instead of a downloadable .ics chip. Only an
                  // actual iMIP invite, though (see isInvitationMethod): this
                  // used to drop EVERY text/calendar part from the metadata,
                  // so a calendar file someone simply sent you arrived as
                  // nothing at all — no card, no chip, no way to download it,
                  // because the bytes were never recorded either.
                  if (
                    (a.contentType ?? "").toLowerCase().startsWith("text/calendar") &&
                    a.content
                  ) {
                    const ics = parseIcs(a.content.toString("utf8"));
                    if (ics?.event) calendarJson = JSON.stringify(ics);
                    if (ics?.event && isInvitationMethod(ics.method)) continue;
                    // otherwise fall through: it is a file like any other
                  }
                  const cid = a.cid ?? (a.contentId ? a.contentId.replace(/[<>]/g, "") : null);
                  // "Inline" means the body actually embeds this part — NOT
                  // merely that it carries a Content-ID. Gmail re-attaches a
                  // forwarded inline image as a plain attachment that keeps its
                  // old Content-ID; treating that as inline would hide it from
                  // the attachment list while the HTML never references it, so
                  // it would vanish entirely. Require a real cid reference.
                  const inline = htmlReferencesCid(html, cid);
                  const size = a.size ?? (a.content ? a.content.length : 0);
                  const contentType = a.contentType ?? "application/octet-stream";
                  metas.push({
                    index: i,
                    filename: a.filename ?? null,
                    contentType,
                    size,
                    inline,
                    contentId: cid,
                  });
                  // Cap cached blobs: a very large attachment would block the
                  // (synchronous) SQLite write on the event loop — stalling every
                  // other request — and bloat the cache DB. Over the cap we keep
                  // the metadata (the chip still shows its size) but skip caching
                  // the bytes.
                  if (a.content && a.content.length <= 25 * 1024 * 1024) {
                    insertAttachment({
                      accountId: account.id,
                      messageId: m.id,
                      idx: i,
                      filename: a.filename ?? null,
                      contentType,
                      size,
                      inline,
                      contentId: cid,
                      data: a.content,
                    });
                  }
                }
                const hasAttachments = metas.some((x) => !x.inline);
                setMessageBody(
                  m.id,
                  text || null,
                  html,
                  makeSnippetFor(text, metas),
                  metas.length ? JSON.stringify(metas) : null,
                  hasAttachments,
                  calendarJson,
                );
                bodiesFetched++;
              }
              const uids = unseen.filter((x) => x.mailbox === mailbox).map((x) => x.imap_uid);
              if (uids.length) {
                await client.messageFlagsAdd(uids, ["\\Seen"], { uid: true }).catch(() => {});
              }
            } finally {
              lock.release();
            }
          }
        }, signal);
      });
    } catch {
      // Non-fatal: fall back to cached bodies/snippets. Signal it so the UI can
      // offer a retry instead of leaving bubbles stuck on a "…" placeholder.
      bodiesError = missing.length > 0;
    }
  }

  // Everything below is the "the user actually read this" commit, gated on markRead
  // (see the note at the top) — for a pure body fetch we skip it entirely so an
  // abandoned load never flips \Seen, recomputes the badge, or fires a receipt.
  if (markRead) {
    // Reciprocal read receipts (the symmetric WhatsApp-style deal): when the switch
    // is on, reading an incoming message that asked for a receipt auto-sends our own
    // MDN back — no manual confirm. Captured from `unseen` (the messages we're about
    // to flip to read) BEFORE markThreadRead, filtered to incoming requests we haven't
    // answered yet. Best-effort and AFTER the local read commits, so a flaky SMTP hop
    // never blocks opening the chat; markMdnSent stops us re-sending on the next open.
    const receiptTargets = readReceiptsOn(account)
      ? unseen.filter((m) => m.direction === "in" && m.dn_to && m.mdn_sent !== 1)
      : [];

    // Clear the unread state locally so the badge reflects "read" at once, even when
    // every body was already cached (no connection opened).
    transaction(() => {
      markThreadRead(account.id, threadId);
      recomputeThread(threadId);
      recomputeThreadParticipants(threadId);
      const thread = getThread(account.id, threadId);
      if (thread) recomputeContact(thread.contact_id);
    });

    for (const m of receiptTargets) {
      try {
        await sendMdn(account, {
          to: m.dn_to as string,
          originalMessageId: m.message_id,
          subject: m.subject,
        });
        markMdnSent(account.id, m.id);
      } catch {
        // Best-effort: leave mdn_sent=0 so the next open retries the receipt.
      }
    }
  }

  return { bodiesFetched, bodiesError };
}

// How long the Sent-UID reconcile may hold the per-account lock before it gives up.
// Deliberately short: it's a best-effort, retry-next-open enrichment, so freeing the
// lock fast for the user's real sync/open matters far more than completing it now.
const RECONCILE_TIMEOUT_MS = 25_000;

/**
 * Adopt the real Sent-folder UID for any locally-mirrored sent message in this thread
 * still at imap_uid 0. Without it, zero-state can't fetch that message's attachments
 * or inline (cid:) images — both need (mailbox, uid) — so download/audio chips and
 * embedded images 404. Gmail auto-files Sent (we never APPEND → no APPENDUID to
 * capture) but preserves our Message-ID, so a HEADER search of Sent/All-Mail finds it.
 *
 * Runs on every real display/read open — kept a SEPARATE call from openThread (which
 * only fetches when bodies are missing / a read is committed — a re-opened sent message
 * has neither, so folding it in would never fire the reconcile). Best-effort +
 * self-healing: a miss (Gmail hasn't filed
 * it yet, or a provider that rewrote the Message-ID) leaves uid 0 and the next open
 * retries. Once adopted, the message is no longer pending, so the search stops.
 */
export async function reconcileSentUids(
  account: AccountRow,
  threadId: string,
  signal?: AbortSignal,
): Promise<void> {
  // Only chase RECENT sends. A message that's still uid 0 after a week won't ever
  // reconcile (a provider that rewrote its Message-ID), so searching it on every
  // open is pure connection churn — bound it. Gmail files within seconds, so this
  // never costs a real reconcile.
  const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - RECENT_MS;
  const pendingSent = getPendingSentMessages(account.id, threadId).filter(
    (m) => m.message_id && m.date > cutoff,
  );
  if (pendingSent.length === 0) return;
  try {
    await withAccountLock(account.id, async () => {
      // This best-effort reconcile runs on EVERY thread open and holds the per-account
      // lock while it SEARCHes Gmail — and that SEARCH can be slow or wedge entirely.
      // Bound the LOCKED section tightly (well under the lock's own 150s backstop) so a
      // sluggish search can't make the user's actual sync/open queue behind it: on
      // timeout we reject, release the lock immediately, and (via the outer catch) just
      // leave uid 0 to retry on the next open. The abandoned search keeps its own pooled
      // connection, cleaned up by withPooledClient when it finally settles.
      const work = withPooledClient(
        account,
        async (client) => {
          const found = await locateServerCopies(
            client,
            account,
            pendingSent.map((m) => m.message_id),
          );
          for (const m of pendingSent) {
            const mid = m.message_id;
            const hit = mid ? found.get(mid) : undefined;
            if (mid && hit) {
              adoptServerIdentity(m.id, mid, hit.mailbox, hit.uid, m.has_attachments === 1);
            }
          }
        },
        signal,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const guard = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("reconcileSentUids timed out")),
          RECONCILE_TIMEOUT_MS,
        );
        timer.unref?.();
      });
      try {
        await Promise.race([work, guard]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    });
  } catch {
    // Search-hostile server / transient IMAP error / our own time-bound — leave uid 0,
    // retry next open. Never let a Sent-UID reconcile failure surface to the user.
  }
}
