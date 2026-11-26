// Take down the notification for a conversation the user has just opened.
//
// A notification still sitting in the shade for a message already read is a
// small lie the app tells repeatedly, and the kind most likely to make someone
// turn notifications off altogether. Android clears one when it is TAPPED
// (setAutoCancel), which covers exactly the case where the user did not need
// clearing — they came in some other way, read the message, and the notice stays.
//
// THE ID IS COMPUTED IN JAVA, not here. The shell is told WHICH conversation,
// as the same two values the notification was posted under, and it derives the
// id with the same method that posted it. Reimplementing that here — a string
// concatenation plus Java's hashCode, in JavaScript — would be two definitions
// of one id, which is two chances to cancel the wrong notification or none.
"use client";

import { nativeSend } from "./native-channel";
import { isNativeShell } from "./shell";
import { getActiveAccountEmail } from "./active-account";

/**
 * Ask the shell to clear this conversation's notification.
 *
 * `identity` must be what MailNotifier used: references[0], else In-Reply-To,
 * else the Message-ID, else the sender's address — i.e. the thread's root
 * message-id where there is one. Passing anything else cancels nothing, which
 * is the safe direction to be wrong in.
 */
export function cancelConversationNotification(identity: string | null | undefined): void {
  if (!isNativeShell() || !identity) return;
  const mailbox = getActiveAccountEmail();
  if (!mailbox) return;
  nativeSend(`notify:cancel:${JSON.stringify({ mailbox, identity })}`);
}

/**
 * The identity of a conversation, from what the chat screen already holds.
 *
 * Mirrors MailNotifier's choice exactly, and for the same reason the notifier
 * made it: the thread's ROOT message-id is the one value every message in the
 * conversation agrees on, so a notification posted for the newest message can
 * be cancelled by a screen that only knows the thread.
 */
export function conversationIdentity(threadKey: string | null | undefined): string | null {
  if (!threadKey) return null;
  // Thread keys are "mid:<root@host>" or, for mail with no message-ids at all,
  // "subj:<address>:<subject>" — in which case the notifier fell back to the
  // sender's address, which is that key's second segment.
  if (threadKey.startsWith("mid:")) return threadKey.slice(4);
  if (threadKey.startsWith("subj:")) return threadKey.split(":")[1] ?? null;
  return null;
}
