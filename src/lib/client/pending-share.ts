// A share in flight, from the system share sheet to the conversation it lands in.
//
// The share screen does not send and does not compose. It asks WHO and WHICH
// conversation, and then puts the person inside that chat with the files already
// attached to the composer and the shared text already in it — the same place
// they would be if they had attached the files themselves. Everything that makes
// the composer good (attachment chips, the recipient bar, formatting, the undo
// window, retry on a failed send) is therefore theirs for free, and the screen
// keeps no second, poorer copy of any of it.
//
// That is also why the payload lives HERE for the whole flow instead of being
// consumed on arrival: Back out of the wrong conversation and the share screen
// must still have it, with the topic list exactly as it was. It is cleared when
// the message is actually sent, or when the person leaves the flow.
//
// Module memory, not sessionStorage: a File cannot be serialized, and the staged
// copies on the Android side are deleted as soon as they are read. A reload loses
// the share — which is honest, because by then there is nothing left to re-read.

/** Who the share is going to. `contactId` is null for an address typed by hand. */
export interface ShareRecipient {
  address: string;
  name: string | null;
  contactId: string | null;
}

export interface PendingShare {
  /** Null until a recipient is picked — and kept, so Back returns to their topics. */
  recipient: ShareRecipient | null;
  /** The title the sharing app gave. The share's own, never a destination's. */
  subject: string;
  /** Shared text/url, seeded into the composer. */
  body: string;
  files: File[];
  /** The conversation it is being taken into, while the person is in it. The
   *  subject is the DESTINATION's — an existing topic keeps its own, and a new
   *  one gets the name just typed. Deliberately not written back over the share's
   *  own title: step into the wrong topic, press Back, and the name offered for a
   *  new conversation would otherwise have become that topic's subject. */
  target: { threadId: string; contactId: string; subject: string } | null;
}

/** Mirrors ChatScreen's DRAFT_THREAD_ID: a conversation that does not exist yet. */
export const DRAFT_SHARE_THREAD = "new";

let pending: PendingShare | null = null;

export function setPendingShare(p: PendingShare): void {
  pending = p;
}

/** The share in flight, whatever stage it is at (null when there is none). */
export function getPendingShare(): PendingShare | null {
  return pending;
}

/** Remember who was picked, so Back comes back to their topic list. */
export function setShareRecipient(recipient: ShareRecipient | null): void {
  if (pending) pending = { ...pending, recipient, target: null };
}

/** Aim the share at a conversation — the step before routing into it. */
export function setShareTarget(target: {
  threadId: string;
  contactId: string;
  subject: string;
}): void {
  if (!pending) return;
  pending = { ...pending, target };
}

/** Backed out of that conversation: the payload stays, the destination does not. */
export function clearShareTarget(): void {
  if (pending) pending = { ...pending, target: null };
}

/** The share aimed at THIS chat, or null — the chat's own question. */
export function shareFor(threadId: string): PendingShare | null {
  return pending && pending.target?.threadId === threadId ? pending : null;
}

/** Sent, or abandoned. */
export function clearPendingShare(): void {
  pending = null;
}
