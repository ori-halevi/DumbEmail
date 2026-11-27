// A share on its way INTO a conversation.
//
// The share screen used to send the mail itself and navigate once SMTP answered,
// which left the person watching a spinner on a screen that had already done its
// job — for the one action where every chat app in the world shows the message
// immediately. So the screen no longer sends: it picks the destination, parks the
// payload here, and goes to that chat. The chat picks it up and sends it the way
// it sends anything else, which means the optimistic bubble, the undo window and
// the retry-on-failure all come for free instead of being rebuilt here.
//
// Unlike the pending FORWARD (sessionStorage, so it survives a reload) this lives
// in module memory, because a File cannot be serialized and the staged copies on
// the Android side are deleted as soon as they are read. A reload therefore loses
// it — which is why the pickup consumes it and sends straight away, rather than
// leaving it parked in a composer the person might reload.

export interface PendingShare {
  /** The chat to land in. DRAFT_SHARE_THREAD ("new") means "create it on send". */
  threadId: string;
  contactId: string;
  /** The recipient — carried for a new conversation, which has no thread to ask. */
  to: { address: string; name: string | null };
  /** Subject for a new conversation; an existing topic keeps its own. */
  subject: string;
  /** The note the person typed on the share screen (plain text). */
  body: string;
  files: File[];
}

/** Mirrors ChatScreen's DRAFT_THREAD_ID: a conversation that does not exist yet. */
export const DRAFT_SHARE_THREAD = "new";

let pending: PendingShare | null = null;

export function setPendingShare(p: PendingShare): void {
  pending = p;
}

/** Read without consuming — for the draft chat's synthetic header, which renders
 *  before the pickup effect runs and must not eat the payload. */
export function peekPendingShareFor(threadId: string): PendingShare | null {
  return pending && pending.threadId === threadId ? pending : null;
}

/** Read AND consume, iff it targets this chat. One-shot: a remount of the same
 *  chat must not send the same files a second time. */
export function takePendingShareFor(threadId: string): PendingShare | null {
  if (!pending || pending.threadId !== threadId) return null;
  const p = pending;
  pending = null;
  return p;
}

export function clearPendingShare(): void {
  pending = null;
}
