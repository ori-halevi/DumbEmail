// Shared data shapes returned by the API and consumed by the client.
import type { Direction } from "../db/types";

export interface AccountDTO {
  email: string;
  displayName: string | null;
  lastSyncAt: number | null;
  // ms the user first pressed "start" on the empty Chats screen, or null for a
  // fresh / freshly-wiped mailbox (→ the onboarding invite, no auto-sync yet).
  startedAt: number | null;
  status: string;
}

/** One of the user's logged-in accounts, for the multi-account switcher in the
 *  profile menu. Carries the id (to switch to it) and an unread badge. */
export interface SessionAccountDTO {
  id: string;
  email: string;
  displayName: string | null;
  status: string;
  unreadCount: number;
}

/** One account row for the admin dashboard (no secrets) — with cached-data
 *  counts used across the Users / Storage / Activity tabs. */
export interface AdminAccountDTO {
  id: string;
  email: string;
  status: string; // "active" | "pending" | "suspended" | "error"
  createdAt: number;
  lastSyncAt: number | null;
}

/** An operator pre-approval: an email cleared to skip the approval gate before
 *  that person has signed up. Consumed at their first login. */
export interface PreapprovalDTO {
  email: string;
  createdAt: number;
}

/** System-wide counters for the admin Overview tab — all real & live (the server
 *  holds no mail, so there are deliberately no message/contact counts). */
export interface AdminOverviewDTO {
  totalUsers: number;
  active: number;
  pending: number;
  suspended: number;
  avatarCount: number;
  avatarBytes: number;
  dbBytes: number;
}

/** Everything the server persists about ONE account — the data-transparency view.
 *  Returned to the user for their own account, and to an admin for any account.
 *  Carries NO secret: the app password is never included (only whether one is
 *  stored at rest, which in zero-state is false). */
export interface AccountDataDTO {
  id: string;
  email: string;
  displayName: string | null;
  status: string;
  authType: string;
  createdAt: number;
  lastSyncAt: number | null;
  // When the user first pressed "bring my mail" (the onboarding gate). Held
  // durably on the server, so it belongs in the complete record/export.
  startedAt: number | null;
  imapHost: string;
  imapPort: number;
  // False in zero-state: the server holds only a placeholder, the real password
  // lives in the browser. True only if a real secret is encrypted at rest.
  passwordStored: boolean;
  // The exact encrypted value we hold in place of a password (AES-GCM
  // ciphertext). NOT the password — in zero-state it decrypts to a harmless
  // placeholder. Shown verbatim so the user sees precisely what we keep.
  passwordEnc: string | null;
  // The full UI preferences object synced to this account (theme, language, …).
  prefs: Record<string, unknown>;
  // NOTE: no avatar field — the server stores no personal/account photo. Contact
  // photos are resolved on the fly and cached only in the browser (OPFS); the
  // server's avatar_cache holds public domain logos keyed by `@domain` only.
}

/** The self-view payload: the account's own data plus the browser's logged-in
 *  sessions (also the user's own data). */
export interface MyDataDTO {
  data: AccountDataDTO;
  session: { accounts: { email: string; status: string }[]; activeEmail: string };
}

/** A complete picture of what physically lives in the server database — the admin
 *  "everything the server holds" view. */
export interface AdminDataInventoryDTO {
  tables: { name: string; rows: number; bytes: number; columns: number; durable: boolean }[];
  avatar: {
    total: number;
    bytes: number;
    bySource: { source: string; count: number }[];
    newest: number | null;
    oldest: number | null;
  };
  db: {
    pageCount: number;
    pageSize: number;
    bytes: number;
    walBytes: number;
    freePages: number;
    journalMode: string;
  };
}

export interface ContactDTO {
  id: string;
  email: string;
  // The real/derived display name (from the mail headers or the address). This is
  // the ground truth and the name used on any mail we send — never the alias.
  name: string;
  // A user-chosen local alias shown in place of `name`, or null. The UI keeps
  // `name` visible (small / in parentheses) so the real identity stays legible.
  customName: string | null;
  avatarColor: string;
  lastMessageAt: number | null;
  lastSnippet: string | null;
  messageCount: number;
  // How many 1:1 conversation topics exist with this contact (threads with
  // messages) — shown on the contacts list. 0 on single-contact reads.
  threadCount: number;
  unreadCount: number;
  senderType: "person" | "channel" | "bot";
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  snoozedUntil: number | null;
  // A plain-text glimpse of an unsent local draft on this contact's most recent
  // topic (Telegram's "Draft:" label). Local-only (OPFS), so optional — the
  // server path never sets it. null/undefined → no draft.
  draftPreview?: string | null;
  canUnsubscribe: boolean;
  // When we last sent this sender an unsubscribe request, or null. Local memory:
  // it means "we asked on this date", never "you are unsubscribed" — no sender
  // reports back, and compliance can take days.
  unsubscribedAt: number | null;
  hasDirect: boolean; // has a 1:1 (non-group) thread — drives people/groups split
  inInbox: boolean; // 1:1 conversation is in the Inbox (active) vs archived
}

export interface GroupThreadDTO {
  threadId: string;
  contactId: string;
  subject: string | null; // the group's real "name" (the email subject)
  customName: string | null; // user-chosen local alias, shown in place of subject
  snippet: string | null;
  lastMessageAt: number | null;
  unreadCount: number;
  participants: AddressDTO[];
  muted: boolean; // local-only: notifications silenced
  archived: boolean; // local-only: hidden from the Groups list
  inInbox: boolean; // group conversation is in the Inbox (active) vs archived
  // Plain-text glimpse of an unsent local draft on this group (Telegram's "Draft:"
  // label). Local-only (OPFS); null/undefined → no draft.
  draftPreview?: string | null;
}

export interface ThreadDTO {
  id: string;
  contactId: string;
  subject: string | null;
  // A user-chosen local alias for this conversation/group, or null. The subject
  // (real email data) is never changed by it.
  customName: string | null;
  snippet: string | null;
  lastMessageAt: number | null;
  messageCount: number;
  unreadCount: number;
  // Everyone on the conversation besides the account, and whether that makes it
  // a group chat (2+ others) rather than a 1:1.
  participants: AddressDTO[];
  isGroup: boolean;
  muted: boolean; // local-only: notifications silenced
  archived: boolean; // local-only: hidden from the list
  inInbox: boolean; // conversation is in the Inbox (active) vs archived
  // Silent members (🟡 local layer): addresses auto-Bcc'd on every message you
  // send here. NOT part of `participants` — invisible to everyone, including the
  // visible cast. They receive only your messages, never the others' replies.
  silentBcc: AddressDTO[];
  // Plain-text glimpse of an unsent local draft on this topic (Telegram's "Draft:"
  // label). Local-only (OPFS); null/undefined → no draft.
  draftPreview?: string | null;
}

export interface AddressDTO {
  name: string | null;
  address: string | null;
}

/** A URL shared in a conversation with a contact — for the contact profile. */
export interface SharedLinkDTO {
  url: string;
  messageId: string;
  threadId: string;
  date: number;
}

export interface AttachmentDTO {
  index: number;
  filename: string | null;
  contentType: string;
  size: number;
  url: string; // same-origin download endpoint
  // Zero-state only: when set (by resolveAttachmentBlobs), the chip's bytes were
  // NOT pre-fetched — the client downloads this part lazily via the relay on click,
  // using these IMAP coordinates. Absent in the server path, where `url` works.
  mailbox?: string;
  imapUid?: number;
}

export interface LinkPreviewDTO {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

export interface MediaItemDTO {
  messageId: string;
  index: number;
  filename: string | null;
  contentType: string;
  size: number;
  date: number;
  url: string; // download endpoint (append ?inline=1 to render in <img>)
  isImage: boolean;
}

export interface CalendarEventDTO {
  summary: string | null;
  start: number | null; // epoch ms
  end: number | null; // epoch ms
  allDay: boolean;
  location: string | null;
  organizer: string | null;
  method: string | null; // REQUEST | REPLY | CANCEL | PUBLISH
  canRespond: boolean; // a REQUEST with an organizer we can RSVP to
}

export interface SearchResultDTO {
  messageId: string;
  threadId: string;
  contactId: string;
  subject: string | null;
  snippet: string | null;
  fromName: string | null;
  fromEmail: string | null;
  date: number;
  direction: Direction;
}

// One message in a raw mail folder (Spam / Trash) — a flat, live view of the
// server folder, NOT part of the chat/contact model. `uid` identifies it within
// its mailbox; there is no thread to open into.
export interface FolderMessageDTO {
  uid: number;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  date: number;
  seen: boolean;
  senderType: "person" | "channel" | "bot";
}

// The full body of a folder message (Spam / Trash), fetched live for the reader.
// `html` is already server-sanitized (remote images held back); `text` is the
// plain-text fallback.
export interface FolderMessageBodyDTO {
  uid: number;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  to: AddressDTO[];
  date: number;
  html: string | null;
  // Fidelity-sanitized full HTML for the "show original" iframe (null if no HTML).
  sourceHtml: string | null;
  text: string | null;
}

// A distilled glimpse of a quoted/forwarded block — see previewQuote.
export interface QuotePreviewDTO {
  kind: "forward" | "reply" | "quote";
  author: string | null;
  subject: string | null;
  text: string;
}

// One message in an accumulated (recursive) quote — see parseQuoteChain. The chain
// drives the "smart" full view: the whole reply history as a readable list.
export interface QuoteMessageDTO {
  author: string | null;
  subject: string | null;
  text: string;
}

export interface MessageDTO {
  id: string;
  threadId: string;
  direction: Direction;
  fromEmail: string | null;
  fromName: string | null;
  to: AddressDTO[];
  cc: AddressDTO[];
  subject: string | null;
  date: number; // sender's Date: header (claimed send time) — for DISPLAY
  // Ordering ground truth: the IMAP INTERNALDATE (real mailbox receive time, what
  // Gmail shows), falling back to `date` when unknown. Sort message lists by THIS,
  // never by `date` — a skewed/forged sender clock must not reorder the chat.
  orderAt: number;
  snippet: string | null;
  attachments: AttachmentDTO[];
  // Visible (quote-trimmed) plain text — used for display fallback and previews.
  bodyText: string | null;
  // Sanitized visible HTML — preferred for display when present (rich text).
  bodyHtml: string | null;
  // The trimmed quoted/forwarded remainder, shown behind a toggle.
  quoted: string | null;
  // Whether `quoted` is HTML (vs. plain text) — render it accordingly. Tracks the
  // source part, NOT bodyHtml: a bare forward collapses its visible body to null
  // while the quoted remainder is still HTML.
  quotedHtml: boolean;
  // A clean, boilerplate-free glimpse of what the quoted block says (author +
  // snippet), or null when there's nothing worth previewing (e.g. a bare
  // signature). Drives the prominent "quoted message" card over the plain "•••".
  quotedPreview: QuotePreviewDTO | null;
  // The quoted block split into the individual messages it carries (recursive reply
  // history, newest first) — drives the expandable "smart" view of the whole chain.
  quoteChain: QuoteMessageDTO[];
  hasBody: boolean;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  inReplyTo: string | null;
  messageId: string | null;
  // Where the message actually lives in IMAP. Needed to fetch it RAW — which is
  // what an export of a mail is (see /api/sync/relay-raw). Null for a message
  // whose coordinates were never recorded; it simply cannot be exported.
  mailbox: string | null;
  imapUid: number | null;
  // Sender identity passed DKIM/DMARC → show a verified ✓.
  verified: boolean;
  // A one-time code detected in the body, ready to copy (null if none).
  otp: string | null;
  // A parsed meeting invite → RSVP card (null if none).
  calendar: CalendarEventDTO | null;
  // Our RSVP, once sent: ACCEPTED | DECLINED | TENTATIVE.
  rsvpStatus: string | null;
  // Read receipts (MDN / RFC 8098), only on our own outgoing messages:
  // we asked for a receipt on this one…
  receiptRequested?: boolean;
  // …and when the recipient's client confirmed they read it (epoch ms), else null.
  readReceiptAt?: number | null;
  // A delivery-status bounce (DSN) reported this sent message as undeliverable to
  // EVERY recipient — a full failure (the red "not delivered"). A partial failure
  // (some recipients bounced, the rest got it) leaves this false and lists the missed
  // addresses in `bouncedRecipients` instead.
  bounced?: boolean;
  // The parsed human reason for the bounce (e.g. "user unknown"), when available.
  bounceReason?: string | null;
  // On a PARTIAL bounce, the recipient address(es) the message didn't reach — the rest
  // were delivered. Empty on a full bounce (the red flag already says it) and on a
  // clean send. Drives the amber "didn't reach X" caveat, not the red flag.
  bouncedRecipients?: string[];
  // An incoming message that asked US for a read receipt (Disposition-Notification-To),
  // and whether we've already replied with our own MDN.
  receiptRequestedByThem?: boolean;
  receiptSent?: boolean;
  // A detected package tracking number → "track" card (null if none).
  tracking: TrackingDTO | null;
  // A detected payment total from a receipt (formatted string, e.g. "$24.90").
  amount: string | null;
  // Client-only: an optimistically-rendered outgoing bubble that the server
  // hasn't confirmed yet ("sending") or that failed to send ("failed"). Never
  // set by the server serializer — present only on locally-created rows.
  sendState?: "sending" | "failed";
}

export interface TrackingDTO {
  carrier: string;
  number: string;
  url: string;
}
