import { useRef } from "react";
import type { MouseEvent, TouchEvent } from "react";

type Options = {
  delay?: number;
  // When set, a clean tap (NOT the click the browser synthesizes after a
  // long-press) runs this — handled in the capture phase, so the row's own
  // <Link>/onClick never also fires. This is what makes "tap toggles selection"
  // rows robust: the same suppression that swallows the post-long-press click
  // also owns the toggle, so a freshly-armed selection can't be flipped back off
  // by that synthetic click. Omit it for plain "long-press opens a menu" rows,
  // where a normal tap should still navigate.
  onTap?: () => void;
};

// Long-press / right-click → a callback, handed back as props to spread onto a
// row. On touch, a ~500ms hold that doesn't travel fires onLongPress; any
// scroll/drag cancels it (so the list still scrolls and tab-swipes freely). The
// synthetic click the browser fires after the press is swallowed (onClickCapture)
// so an underlying <Link> doesn't also navigate. On desktop a right-click opens
// the same menu instead of the browser's. Mirrors the message-bubble gesture in
// ChatScreen, factored out so every long-press row in the app shares one
// implementation — fix a gesture quirk here and it's fixed everywhere.
// Finger travel (px) that cancels a pending long-press — beyond this the user is
// scrolling/swiping, not holding.
const MOVE_CANCEL_PX = 10;
// A touch-driven `contextmenu` lands within this window of the last touch event;
// inside it we ignore the contextmenu (our hold timer already fired), so only a
// genuine mouse right-click (no recent touch) opens the menu.
const TOUCH_CONTEXTMENU_WINDOW_MS = 1200;

export function useLongPress(onLongPress: () => void, opts: Options = {}) {
  const { delay = 500, onTap } = opts;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPos = useRef<{ x: number; y: number } | null>(null);
  // Swallow the click synthesized right after a long-press so the row's <Link>
  // doesn't navigate (and a selection tap doesn't immediately toggle back off).
  const suppressClick = useRef(false);
  // Timestamp of the last touch in this gesture. Touch devices ALSO raise a
  // native `contextmenu` on a long hold — our timer already handles the hold, so
  // a contextmenu that closely follows a touch must be ignored (firing onLongPress
  // a second time would toggle a just-made selection right back off). A real mouse
  // right-click has no recent touch, so it still fires.
  const lastTouch = useRef(0);

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const fire = () => {
    cancel();
    // If the hold already produced a real text selection, the user is selecting
    // text (common in an email app) — defer to that rather than hijacking the
    // gesture, and leave their selection intact. A hold on a non-selectable row
    // (our list rows are `select-none`) selects nothing, so it still fires.
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    suppressClick.current = true;
    sel?.removeAllRanges();
    onLongPress();
  };

  return {
    onTouchStart: (e: TouchEvent) => {
      // A fresh gesture — clear any stale suppression from a press that never
      // produced a click.
      suppressClick.current = false;
      lastTouch.current = e.timeStamp;
      const t = e.touches[0];
      startPos.current = { x: t.clientX, y: t.clientY };
      cancel();
      timer.current = setTimeout(fire, delay);
    },
    onTouchMove: (e: TouchEvent) => {
      lastTouch.current = e.timeStamp;
      const s = startPos.current;
      if (!s) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - s.x) > MOVE_CANCEL_PX || Math.abs(t.clientY - s.y) > MOVE_CANCEL_PX)
        cancel();
    },
    onTouchEnd: (e: TouchEvent) => {
      lastTouch.current = e.timeStamp;
      cancel();
    },
    onTouchCancel: (e: TouchEvent) => {
      lastTouch.current = e.timeStamp;
      cancel();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      cancel();
      // A contextmenu raised by a touch hold (our timer already owns it) — ignore,
      // or it would fire onLongPress twice. Only a genuine mouse right-click, with
      // no touch just before it, opens the menu.
      if (lastTouch.current && e.timeStamp - lastTouch.current < TOUCH_CONTEXTMENU_WINDOW_MS) return;
      onLongPress();
    },
    onClickCapture: (e: MouseEvent) => {
      // The click right after a long-press / swipe — eat it so nothing underneath
      // reacts (navigate, or toggle the just-made selection back off).
      if (suppressClick.current) {
        suppressClick.current = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // A clean tap the caller wants handled here (selection rows). Doing it in
      // the capture phase means the row's <Link>/onClick never also fires.
      if (onTap) {
        e.preventDefault();
        e.stopPropagation();
        onTap();
      }
    },
  };
}
