// Shared data shapes returned by the API and consumed by the client.
import type { Direction } from "../db/types";

export interface AccountDTO {
  email: string;
  displayName: string | null;
  lastSyncAt: number | null;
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
  messages: number;
  contacts: number;
  attachments: number;
  attachmentBytes: number;
}

/** System-wide counters for the admin Overview tab. */
export interface AdminOverviewDTO {
  totalUsers: number;
  active: number;
  pending: number;
  suspended: number;
  messages: number;
  contacts: number;
  attachments: number;
  attachmentBytes: number;
  dbBytes: number;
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
  canUnsubscribe: boolean;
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

/** Aggregated "classic contact info" — groups in common + shared links. Media is
 *  fetched separately via the media endpoint. */
export interface ContactProfileDTO {
  groups: GroupThreadDTO[];
  links: SharedLinkDTO[];
}

export interface AttachmentDTO {
  index: number;
  filename: string | null;
  contentType: string;
  size: number;
  url: string; // same-origin download endpoint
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

export interface MessageDTO {
  id: string;
  threadId: string;
  direction: Direction;
  fromEmail: string | null;
  fromName: string | null;
  to: AddressDTO[];
  cc: AddressDTO[];
  subject: string | null;
  date: number;
  snippet: string | null;
  attachments: AttachmentDTO[];
  // Visible (quote-trimmed) plain text — used for display fallback and previews.
  bodyText: string | null;
  // Sanitized visible HTML — preferred for display when present (rich text).
  bodyHtml: string | null;
  // The trimmed quoted/forwarded remainder, shown behind a toggle. It's HTML
  // when bodyHtml is non-null, otherwise plain text.
  quoted: string | null;
  // A clean, boilerplate-free glimpse of what the quoted block says (author +
  // snippet), or null when there's nothing worth previewing (e.g. a bare
  // signature). Drives the prominent "quoted message" card over the plain "•••".
  quotedPreview: QuotePreviewDTO | null;
  hasBody: boolean;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  inReplyTo: string | null;
  messageId: string | null;
  // Sender identity passed DKIM/DMARC → show a verified ✓.
  verified: boolean;
  // A one-time code detected in the body, ready to copy (null if none).
  otp: string | null;
  // A parsed meeting invite → RSVP card (null if none).
  calendar: CalendarEventDTO | null;
  // Our RSVP, once sent: ACCEPTED | DECLINED | TENTATIVE.
  rsvpStatus: string | null;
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
