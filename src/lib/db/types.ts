// Row shapes for the SQLite cache. These mirror the schema in schema.ts.

export type Direction = "in" | "out";

export interface AccountRow {
  id: string;
  email: string;
  display_name: string | null;
  imap_host: string;
  imap_port: number;
  app_password_enc: string;
  auth_type: string; // "password" | "oauth2" (future)
  status: string; // "active" | "pending" | "suspended" | "error"
  created_at: number;
  last_sync_at: number | null;
  prefs_json: string | null; // JSON: { lang, theme, … } — UI prefs synced across devices
}

export interface ContactRow {
  id: string;
  account_id: string;
  email: string;
  name: string | null;
  avatar_color: string | null;
  last_message_at: number | null;
  last_snippet: string | null;
  message_count: number;
  unread_count: number;
  sender_type: string | null; // "person" | "channel" | "bot" (derived)
  // Populated only by reads that LEFT JOIN contact_state (getContact); the user's
  // alias for this contact. Absent on plain contacts-table reads.
  custom_name?: string | null;
}

/** App-local state for a contact "chat" (pin/mute/archive/snooze + custom name). */
export interface ContactStateRow {
  account_id: string;
  contact_id: string;
  pinned: number; // 0/1
  muted: number; // 0/1
  archived: number; // 0/1
  snoozed_until: number | null; // epoch ms; resurfaces when now >= this
  custom_name: string | null; // user-chosen alias; null = use the real/derived name
}

/** A contact joined with its (optional) local state — the main-list row shape. */
export interface ContactListRow extends ContactRow {
  pinned: number | null;
  muted: number | null;
  archived: number | null;
  snoozed_until: number | null;
  custom_name: string | null; // user-chosen alias (the 🟡 local layer)
  has_unsubscribe: number; // 1 if any message from this contact carries List-Unsubscribe
  has_direct: number; // 1 if this contact has a non-group (1:1) thread
  in_inbox: number; // 1 if any of this contact's 1:1 messages is in the Inbox (active)
  thread_count: number; // how many 1:1 conversation topics this contact has (with messages)
}

/** A group thread for the Groups tab — its subject is the group's "name". */
export interface GroupThreadRow {
  id: string;
  contact_id: string;
  subject: string | null;
  snippet: string | null;
  last_message_at: number | null;
  unread_count: number;
  participants_json: string | null;
  custom_name: string | null; // user-chosen alias for the group (local-only)
  // From the LEFT JOIN on thread_state (local-only flags); null when no state row.
  muted?: number | null; // 0/1
  archived?: number | null; // 0/1
  in_inbox?: number; // 1 if any of the thread's messages is in the Inbox (active)
}

export interface ThreadRow {
  id: string;
  account_id: string;
  contact_id: string;
  thread_key: string;
  subject: string | null;
  snippet: string | null;
  last_message_at: number | null;
  message_count: number;
  unread_count: number;
  participants_json: string | null; // JSON array of {address,name} — everyone but us
  is_group: number; // 0/1 — 2+ other participants
  sender_type: string | null; // "person" | "channel" | "bot" (derived)
  // Populated only by reads that LEFT JOIN thread_state (getThread); the user's
  // alias + local flags for this conversation/group. Absent on plain reads.
  custom_name?: string | null;
  muted?: number | null; // 0/1
  archived?: number | null; // 0/1
  in_inbox?: number; // 1 if any of the thread's messages is in the Inbox (active)
  silent_bcc?: string | null; // JSON array of {address,name} — silent members
}

/** App-local conversation state (pin/mute/snooze/archive). The 🟡 layer. */
export interface ThreadStateRow {
  account_id: string;
  thread_id: string;
  pinned: number; // 0/1
  muted: number; // 0/1
  archived: number; // 0/1
  snoozed_until: number | null; // epoch ms; thread resurfaces when now >= this
  custom_name: string | null; // user-chosen alias for the conversation/group
}

export interface MessageRow {
  id: string;
  account_id: string;
  thread_id: string;
  contact_id: string;
  mailbox: string;
  imap_uid: number;
  message_id: string | null;
  in_reply_to: string | null;
  refs: string | null; // space-joined References
  from_email: string | null;
  from_name: string | null;
  to_json: string | null; // JSON array of {address,name}
  cc_json: string | null;
  subject: string | null;
  date: number; // epoch ms
  direction: Direction;
  snippet: string | null;
  body_text: string | null;
  body_html: string | null;
  has_body: number; // 0/1
  seen: number; // 0/1
  flagged: number; // 0/1
  has_attachments: number; // 0/1
  attachments_json: string | null; // JSON array of {filename,size,contentType}
  bcc_json: string | null; // JSON array of {address,name} — only for messages we sent
  send_state: string | null; // "sending" | "sent" | "failed" | "bounced"
  list_unsubscribe: string | null; // raw List-Unsubscribe header
  list_id: string | null; // List-Id — stable mailing-list room identity
  auth_results: string | null; // Authentication-Results (DKIM/SPF/DMARC)
  gm_thrid: string | null; // Gmail X-GM-THRID
  gm_labels: string | null; // Gmail X-GM-LABELS (JSON)
  calendar_json: string | null; // parsed iMIP invite {method,event}
  rsvp_status: string | null; // ACCEPTED|DECLINED|TENTATIVE (our reply)
  in_inbox: number; // 0/1 — currently in the Inbox (drives Inbox vs Archived)
}

export interface AttachmentRow {
  id: string;
  account_id: string;
  message_id: string;
  idx: number;
  filename: string | null;
  content_type: string | null;
  size: number;
  inline: number; // 0/1
  content_id: string | null;
  data: Buffer | null;
}

/** Lightweight attachment metadata stored on the message row (no blob). */
export interface AttachmentMeta {
  index: number;
  filename: string | null;
  contentType: string;
  size: number;
  inline: boolean;
  contentId: string | null;
}

/** A resolved contact photo, cached instance-wide. source 'none' = a negative
 *  (we looked and found nothing) so we don't re-probe the network every render. */
export interface AvatarCacheRow {
  email: string;
  source: string; // "bimi" | "gravatar" | "favicon" | "none"
  content_type: string | null;
  data: Buffer | null;
  fetched_at: number; // epoch ms — drives TTL re-resolution
}

export interface SyncStateRow {
  account_id: string;
  mailbox: string;
  uid_validity: number | null;
  highest_uid: number; // highest UID we've synced (top of mailbox)
  oldest_uid: number | null; // lowest UID synced so far (for backfill)
  fully_backfilled: number; // 0/1 — reached UID 1
  last_sync_at: number | null;
}
