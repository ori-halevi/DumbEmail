// Row → DTO converters. Keeps JSON parsing and naming in one place.
import type {
  AccountRow,
  AttachmentMeta,
  ContactRow,
  ContactListRow,
  MessageRow,
  ThreadRow,
} from "../db/types";
import { displayNameFor } from "../utils";
import { htmlReferencesCid, htmlToText, sanitizeEmailHtml } from "../mail/html";
import { parseQuoteChain, previewQuote, splitQuotedHtml, splitQuotedText } from "../mail/quote";
import type { QuoteMessage, QuotePreview } from "../mail/quote";
import { extractOtp, extractReceiptTotal, extractTracking, isVerified } from "../mail/inspect";
import { isInvitationMethod } from "../mail/ical";
import type { AccountStatsRow, AdminOverview } from "../db/queries";
import { getUnreadCount } from "../db/queries";
import { isAccountUsable } from "../auth/admin";
import type {
  AccountDTO,
  AccountDataDTO,
  AdminAccountDTO,
  AdminOverviewDTO,
  AddressDTO,
  AttachmentDTO,
  CalendarEventDTO,
  ContactDTO,
  MessageDTO,
  SessionAccountDTO,
  ThreadDTO,
} from "./dto";

function parseCalendar(json: string | null): CalendarEventDTO | null {
  if (!json) return null;
  try {
    const c = JSON.parse(json) as {
      method?: string | null;
      event?: {
        summary?: string | null;
        start?: number | null;
        end?: number | null;
        allDay?: boolean;
        location?: string | null;
        organizer?: string | null;
      } | null;
    };
    if (!c.event) return null;
    const method = c.method ?? null;
    return {
      summary: c.event.summary ?? null,
      start: c.event.start ?? null,
      end: c.event.end ?? null,
      allDay: !!c.event.allDay,
      location: c.event.location ?? null,
      organizer: c.event.organizer ?? null,
      method,
      canRespond: (method === "REQUEST" || method === null) && !!c.event.organizer,
    };
  } catch {
    return null;
  }
}

export function accountDTO(a: AccountRow): AccountDTO {
  return {
    email: a.email,
    displayName: a.display_name,
    lastSyncAt: a.last_sync_at,
    startedAt: a.started_at,
    status: a.status,
  };
}

/** Serialize one logged-in account for the switcher, with its unread badge. */
export function sessionAccountDTO(a: AccountRow): SessionAccountDTO {
  return {
    id: a.id,
    email: a.email,
    displayName: a.display_name,
    status: a.status,
    unreadCount: isAccountUsable(a.status) ? getUnreadCount(a.id) : 0,
  };
}

export function adminAccountDTO(a: AccountStatsRow): AdminAccountDTO {
  return {
    id: a.id,
    email: a.email,
    status: a.status,
    createdAt: a.created_at,
    lastSyncAt: a.last_sync_at,
  };
}

export function accountDataDTO(
  a: AccountRow,
  prefs: Record<string, unknown>,
  passwordStored: boolean,
): AccountDataDTO {
  return {
    id: a.id,
    email: a.email,
    displayName: a.display_name,
    status: a.status,
    authType: a.auth_type,
    createdAt: a.created_at,
    lastSyncAt: a.last_sync_at,
    startedAt: a.started_at,
    imapHost: a.imap_host,
    imapPort: a.imap_port,
    passwordStored,
    passwordEnc: a.app_password_enc ?? null,
    prefs,
  };
}

export function adminOverviewDTO(o: AdminOverview): AdminOverviewDTO {
  return {
    totalUsers: o.totalUsers,
    active: o.active,
    pending: o.pending,
    suspended: o.suspended,
    avatarCount: o.avatarCount,
    avatarBytes: o.avatarBytes,
    dbBytes: o.dbBytes,
  };
}

/** Normalize a stored alias to a non-empty trimmed string or null. */
function cleanAlias(name: string | null | undefined): string | null {
  return name?.trim() || null;
}

export function contactDTO(
  c: ContactRow &
    Partial<
      Pick<
        ContactListRow,
        | "pinned"
        | "muted"
        | "archived"
        | "snoozed_until"
        | "custom_name"
        | "has_unsubscribe"
        | "unsubscribed_at"
        | "has_direct"
        | "in_inbox"
        | "thread_count"
      >
    >,
): ContactDTO {
  return {
    id: c.id,
    email: c.email,
    name: displayNameFor(c.name, c.email),
    customName: cleanAlias(c.custom_name),
    avatarColor: c.avatar_color ?? "#4363d8",
    lastMessageAt: c.last_message_at,
    lastSnippet: c.last_snippet,
    messageCount: c.message_count,
    // Present only on list rows (the subquery); single-contact reads omit it.
    threadCount: c.thread_count ?? 0,
    unreadCount: c.unread_count,
    senderType: (c.sender_type as "person" | "channel" | "bot" | null) ?? "person",
    pinned: c.pinned === 1,
    muted: c.muted === 1,
    archived: c.archived === 1,
    snoozedUntil: c.snoozed_until ?? null,
    canUnsubscribe: c.has_unsubscribe === 1,
    unsubscribedAt: c.unsubscribed_at ?? null,
    // Undefined (a singly-fetched contact) counts as direct, so it's never
    // wrongly hidden from the people tabs.
    hasDirect: c.has_direct !== 0,
    // Same default-active rule: absent reads as in-inbox, so we only ever hide a
    // contact when we positively know their 1:1 is out of the Inbox.
    inInbox: c.in_inbox !== 0,
  };
}

export function threadDTO(t: ThreadRow): ThreadDTO {
  return {
    id: t.id,
    contactId: t.contact_id,
    subject: t.subject,
    customName: cleanAlias(t.custom_name),
    snippet: t.snippet,
    lastMessageAt: t.last_message_at,
    messageCount: t.message_count,
    unreadCount: t.unread_count,
    participants: parseAddrs(t.participants_json),
    isGroup: t.is_group === 1,
    muted: t.muted === 1,
    archived: t.archived === 1,
    inInbox: t.in_inbox !== 0,
    silentBcc: parseAddrs(t.silent_bcc ?? null),
  };
}

function parseAddrs(json: string | null): AddressDTO[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/**
 * Resolve a bounced sent message into FULL vs PARTIAL failure. A DSN flips send_state
 * to 'bounced', but in a group a single bad address (a typo, or a fabricated recipient
 * whose domain has a Null MX) bounces while the message still reaches everyone real —
 * so the alarming red "not delivered" is wrong. The failed address is stored at the
 * head of bounce_reason ("addr: why", see parseBounceReason); compare it to the actual
 * recipients (to+cc+bcc, which already exclude self on outgoing mail):
 *   • FULL  — no per-recipient info (legacy bounce) OR every recipient failed → red flag.
 *   • PARTIAL — some recipient(s) failed, the rest got it → an amber "didn't reach X".
 * NOTE: bounce_reason carries only the most-recent DSN's address, so a message where
 * SEVERAL recipients failed shows the one we last parsed and errs toward "partial"
 * (the softer, usually-correct read for a real-plus-fake group).
 */
function bounceDelivery(m: MessageRow): { bounced: boolean; bouncedRecipients: string[] } {
  if (m.direction !== "out" || m.send_state !== "bounced") {
    return { bounced: false, bouncedRecipients: [] };
  }
  const failed = /^([^\s:@]+@[^\s:]+)\s*:/.exec(m.bounce_reason ?? "")?.[1]?.toLowerCase() ?? null;
  const recipients = [
    ...parseAddrs(m.to_json),
    ...parseAddrs(m.cc_json),
    ...parseAddrs(m.bcc_json),
  ]
    .map((a) => (a.address ?? "").trim().toLowerCase())
    .filter(Boolean);
  const fully = !failed || (recipients.length > 0 && recipients.every((r) => r === failed));
  return { bounced: fully, bouncedRecipients: fully ? [] : [failed!] };
}

function parseAttachments(json: string | null): AttachmentMeta[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function messageDTO(m: MessageRow): MessageDTO {
  const metas = parseAttachments(m.attachments_json);
  const calendar = parseCalendar(m.calendar_json);
  // The RSVP card stands in for the .ics ONLY when this really is an invitation.
  // A calendar file sent as a file keeps its chip — suppressing it made the
  // attachment vanish from a message that plainly had one (the paperclip in the
  // meta row was all that was left).
  const invitation = !!calendar && isInvitationMethod(calendar.method);
  // Map cid: inline images referenced in the HTML to the part download URL.
  const resolveCid = (cid: string): string | null => {
    const hit = metas.find(
      (a) => a.contentId && a.contentId.toLowerCase() === cid.toLowerCase(),
    );
    return hit ? `/api/messages/${m.id}/attachments/${hit.index}?inline=1` : null;
  };
  const body = renderBody(m.body_html, m.body_text, resolveCid);
  // Chips are every part EXCEPT the ones the body actually embeds inline (those
  // render in the HTML). Recomputed from a live cid-reference check rather than
  // the stored `inline` flag, so a part carrying a leftover Content-ID it never
  // uses (a forwarded inline image a client re-attached) still shows as a real
  // attachment instead of vanishing — including on messages synced before the
  // sync-side fix.
  const attachments: AttachmentDTO[] = metas
    .filter(
      (a) =>
        !(invitation && (a.contentType ?? "").toLowerCase().startsWith("text/calendar")) &&
        !htmlReferencesCid(m.body_html, a.contentId),
    )
    .map((a) => ({
      index: a.index,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      url: `/api/messages/${m.id}/attachments/${a.index}`,
    }));

  return {
    id: m.id,
    threadId: m.thread_id,
    direction: m.direction,
    fromEmail: m.from_email,
    fromName: m.from_name,
    to: parseAddrs(m.to_json),
    cc: parseAddrs(m.cc_json),
    subject: m.subject,
    date: m.date,
    orderAt: m.internal_date ?? m.date,
    snippet: m.snippet,
    attachments,
    bodyText: body.text,
    bodyHtml: body.html,
    quoted: body.quoted,
    quotedHtml: body.quotedHtml,
    quotedPreview: body.quotedPreview,
    quoteChain: body.quoteChain,
    hasBody: m.has_body === 1,
    seen: m.seen === 1,
    flagged: m.flagged === 1,
    hasAttachments: m.has_attachments === 1,
    inReplyTo: m.in_reply_to,
    mailbox: m.mailbox ?? null,
    imapUid: m.imap_uid ?? null,
    messageId: m.message_id,
    verified: isVerified(m.auth_results),
    otp: m.direction === "in" ? extractOtp(m.body_text || m.snippet || m.subject) : null,
    calendar,
    rsvpStatus: m.rsvp_status,
    // Read receipts (MDN): only meaningful on our own outgoing messages.
    receiptRequested: m.direction === "out" && m.receipt_requested === 1,
    readReceiptAt: m.direction === "out" ? m.read_receipt_at : null,
    // Delivery outcome — a full bounce (red flag) vs a partial one (amber "didn't
    // reach X" when only a bad/fake address in the group failed). Spreads `bounced`
    // and `bouncedRecipients`.
    ...bounceDelivery(m),
    // Why it bounced (parsed from the DSN), when we could extract it.
    bounceReason: m.direction === "out" ? m.bounce_reason : null,
    // This incoming message asked us for a read receipt, and whether we've sent one.
    receiptRequestedByThem: m.direction === "in" && !!m.dn_to,
    receiptSent: m.mdn_sent === 1,
    tracking: m.direction === "in" ? extractTracking(m.body_text || m.snippet || m.subject) : null,
    amount: m.direction === "in" ? extractReceiptTotal(m.body_text || m.snippet || m.subject) : null,
  };
}

/**
 * Turn a stored body into what the chat renders: a sanitized visible part plus
 * the trimmed quoted remainder. Prefers HTML (rich text) when present, falling
 * back to plain text. `quoted` is HTML iff `html` is non-null.
 */
function renderBody(
  rawHtml: string | null,
  rawText: string | null,
  resolveCid: (cid: string) => string | null,
): {
  html: string | null;
  text: string | null;
  quoted: string | null;
  quotedHtml: boolean;
  quotedPreview: QuotePreview | null;
  quoteChain: QuoteMessage[];
} {
  if (rawHtml && rawHtml.trim()) {
    const split = splitQuotedHtml(rawHtml);
    const opts = { resolveCid, blockRemoteImages: true };
    // The visible body of a "rich" (colour/table/image) message renders on the
    // white "paper" canvas (see HtmlBody) — its own fixed white page, just like the
    // "show original" iframe. So sanitize it in FIDELITY mode: keep the designer's
    // full presentational layout (padding, widths, alignment, borders, button
    // styling) instead of colours-only, which collapsed designed mail into cramped,
    // left-aligned text. Values are still validated, so this stays XSS-safe even
    // outside the sandbox (the same fidelity output already renders in the source
    // view). The quoted remainder renders INLINE in the themed bubble (no paper), so
    // it keeps the conservative colours-only treatment.
    const html = sanitizeEmailHtml(split.visible, { ...opts, fidelity: true }) || null;
    const quoted = split.quoted ? sanitizeEmailHtml(split.quoted, opts) || null : null;
    const ptSplit = rawText ? splitQuotedText(rawText) : null;
    // Plain-text projection of the body, used only when there's no html part.
    // Mirror the html split: when the visible html collapsed to nothing because
    // the whole message was a forward/quote (a bare forward), the text fallback
    // collapses too — otherwise the forwarded content renders twice, once as the
    // raw body and again inside the quoted card.
    const text = !html && quoted ? null : ptSplit ? ptSplit.visible || rawText : null;
    // Preview from the plain-text quote when we have one (cleanest source);
    // otherwise flatten the HTML quote. The fallback matters for a bare forward:
    // its plain-text part keeps the divider "visible", so the plain split yields
    // no quoted block and we'd lose the "ציטוט מ:" card without it.
    const quotedPlain =
      (ptSplit?.quoted || "") || (split.quoted ? htmlToText(split.quoted) : "");
    const quotedPreview = quoted ? previewQuote(quotedPlain) : null;
    // The full recursive chain, parsed from the same plain-text projection.
    const quoteChain = quoted ? parseQuoteChain(quotedPlain) : [];
    // `quoted` here is sanitized HTML — even for a bare forward whose visible
    // `html` collapsed to null, the quoted remainder is still HTML.
    return { html, text, quoted, quotedHtml: quoted != null, quotedPreview, quoteChain };
  }
  if (rawText) {
    const split = splitQuotedText(rawText);
    return {
      html: null,
      text: split.visible || rawText,
      quoted: split.quoted || null,
      quotedHtml: false,
      quotedPreview: split.quoted ? previewQuote(split.quoted) : null,
      quoteChain: split.quoted ? parseQuoteChain(split.quoted) : [],
    };
  }
  return {
    html: null,
    text: null,
    quoted: null,
    quotedHtml: false,
    quotedPreview: null,
    quoteChain: [],
  };
}
