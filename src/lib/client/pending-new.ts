// A conversation that is about to exist.
//
// Starting one used to mean filling in a form — a recipient, a subject, a
// first line, a "start" button — which is the shape of a mail client, and
// this app is not one. Now picking who it is with takes you straight into the
// conversation itself: an empty chat, with the composer the hundredth message
// would be written in. The thread does not exist in the mailbox until the
// first message is sent, so until then this holds the one thing the empty
// chat cannot look up — who it is going to.
//
// Module memory, like the share store it is modelled on. A reload loses it,
// which is honest: by then the person is looking at a conversation with no
// recipient, and the chat sends them back rather than pretending.

export interface NewConversation {
  /** Who it is going to. More than one makes it a group on the first send. */
  to: { address: string; name: string | null }[];
  /** The subject, as typed before entering. Editable in the chat itself. */
  subject: string;
  /** What the header shows until the conversation has a name of its own. */
  title: string;
  /**
   * Where this conversation's draft is parked in the mailbox, once it has
   * been saved there. Kept so the NEXT save replaces it: a conversation that
   * saves itself every time you leave it would otherwise fill the Drafts
   * folder with versions of itself.
   */
  draft?: { mailbox: string; uid: number } | null;
}

/** The thread id a conversation has before it has one (ChatScreen's own). */
export const DRAFT_THREAD = "new";

let pending: { contactId: string; entry: NewConversation } | null = null;

export function stageNewConversation(contactId: string, entry: NewConversation): void {
  pending = { contactId, entry };
}

/** The staged conversation for this draft chat, if this is the one it was for. */
export function newConversationFor(contactId: string): NewConversation | null {
  return pending && pending.contactId === contactId ? pending.entry : null;
}

/**
 * Patch the staged conversation — but only if it is still the one meant.
 *
 * A draft save resolves after the person has left, and by then the staging
 * may belong to a different conversation. Without the key, conversation A's
 * draft coordinates landed on conversation B, and B's next save passed them
 * as `prev` — which does not just mislabel anything: it DELETES A's draft
 * from the mailbox.
 */
export function updateNewConversation(contactId: string, patch: Partial<NewConversation>): void {
  if (pending && pending.contactId === contactId) {
    pending.entry = { ...pending.entry, ...patch };
  }
}

/** Sent, or abandoned. */
export function clearNewConversation(): void {
  pending = null;
}
