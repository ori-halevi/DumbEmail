import type React from "react";

/**
 * The ONE send-key policy for every composer (chat reply, new-conversation
 * overlay, share screen) — kept here so the screens can't drift apart:
 *
 *  - Ctrl/Cmd+Enter always sends — an escape hatch that works even when plain
 *    Enter is a newline.
 *  - Shift+Enter is always a newline.
 *  - Plain Enter sends only when ALL hold: a real pointer (mouse/trackpad ⇒
 *    physical keyboard), the "Enter to send" pref, and no on-screen keyboard
 *    up. The soft keyboard's return key must never fire off a message
 *    (matching WhatsApp/Telegram) — including when a mouse is plugged into a
 *    phone, which flips the pointer media query while typing stays on-screen;
 *    that's what the keyboardOpen signal catches.
 *  - Nothing fires while an IME is composing (or on the legacy keyCode-229
 *    signal some engines still emit) so Enter confirming a candidate can't
 *    send a half-typed message.
 *
 * Returns true when the key was handled (a send fired and the default was
 * prevented); the caller has nothing left to do for that event.
 */
export function handleComposerSendKey(
  e: React.KeyboardEvent,
  opts: {
    /** From useHasFinePointer() — a mouse/trackpad is the primary pointer. */
    finePointer: boolean;
    /** prefs.enterToSend. */
    enterToSend: boolean;
    /** Live "soft keyboard is up" signal, where the screen tracks one. */
    keyboardOpen?: boolean;
    send: () => void;
  },
): boolean {
  if (e.key !== "Enter") return false;
  const native = e.nativeEvent as KeyboardEvent;
  if (native.isComposing || native.keyCode === 229) return false;
  if (e.metaKey || e.ctrlKey) {
    e.preventDefault();
    opts.send();
    return true;
  }
  if (e.shiftKey) return false;
  if (!opts.finePointer || !opts.enterToSend || opts.keyboardOpen) return false;
  e.preventDefault();
  opts.send();
  return true;
}
