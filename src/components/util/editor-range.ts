"use client";

// Saving and restoring the composer's selection across a UI interruption.
//
// WHY THIS EXISTS AT ALL: `document.execCommand("createLink")` acts on the
// CURRENT selection, and anything that takes focus — a system prompt, or a sheet
// of ours with an autofocused input — collapses it. Without a save/restore the
// command has nothing to link: either nothing happens, or the anchor lands on
// the caret instead of the words.
//
// A sheet of ours is not exempt from that (focus is focus), but unlike a system
// dialog it is OURS: it opens when we say, it cannot steal focus a second time
// behind our back, and the restore happens on a path we control. That is the
// difference that makes this reliable rather than a workaround.

/** The live selection, but only when it is a real, non-collapsed range INSIDE
 *  `editor`. Anything else (no selection, a caret, a selection elsewhere on the
 *  page) is not something the formatting commands may act on. */
export function rangeInside(editor: HTMLElement | null): Range | null {
  const sel = typeof window === "undefined" ? null : window.getSelection();
  if (!editor || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? range : null;
}

/** Put a saved range back and return focus to the editor, so the next
 *  execCommand acts on the words the person actually selected. */
export function restoreRange(editor: HTMLElement | null, range: Range | null): boolean {
  if (!editor || !range) return false;
  editor.focus();
  const sel = window.getSelection();
  if (!sel) return false;
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

/**
 * What the person typed, turned into something a mail client will follow.
 *
 * A bare `example.com` in an href is read as a RELATIVE path, so the link would
 * point inside the message instead of at the web — the single most likely way
 * for someone to produce a dead link here. A scheme we recognise is left exactly
 * as typed; anything else gets https://. Returns null when there is nothing
 * usable, so the caller can refuse rather than insert a broken anchor.
 */
export function normalizeLinkUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  // mailto:/tel: carry no "//" and must survive untouched.
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  // A scheme we do NOT want to create on someone's behalf (javascript:, data:).
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
  if (v.includes("@") && !v.includes("/")) return "mailto:" + v;
  return "https://" + v;
}
