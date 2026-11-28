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

import { clearDraftNote } from "@/lib/client/pending-forward";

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
  // A conversation that has not been written yet cannot inherit words written
  // for a different one. The composer note of a draft chat lives under ONE
  // sessionStorage key for the whole app (it has no thread to belong to), and
  // only the forward path used to clear it — so a sentence typed to one person
  // and abandoned came back in the next new conversation's composer, with
  // somebody else's name in the recipient bar and a Send button next to it.
  clearDraftNote();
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

/**
 * Sent, or abandoned.
 *
 * Keyed, like the patch above and for the same reason: this runs from an
 * effect cleanup, and React runs every cleanup in a commit before any setup —
 * so an unkeyed clear during a pane swap threw away the staging of the
 * conversation the person was ON THEIR WAY INTO, leaving a chat with no
 * recipient that refuses every send. Passing no key clears whatever is there,
 * which is right only when the conversation itself has just been sent.
 */
export function clearNewConversation(contactId?: string): void {
  if (contactId === undefined || (pending && pending.contactId === contactId)) pending = null;
}
