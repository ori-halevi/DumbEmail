"use client";

import { useEffect, type RefObject } from "react";

// Keep a full-height chat surface fitting the space *above* the on-screen
// keyboard, so opening the keyboard doesn't pan the whole view (background and
// all) upward — the classic mobile "fixed element jumps with the keyboard" bug,
// which also makes a short message list look empty as its bubbles slide off-top.
//
// How: on mobile (`interactive-widget=resizes-visual`, the default) the keyboard
// shrinks the *visual* viewport but not the layout viewport; the browser then
// pans to reveal the focused composer. By clamping the surface's height to the
// visual-viewport height while the keyboard is up, the composer already sits in
// view, the browser has nothing to pan, and only the content reflows above the
// keyboard. Background and message bubbles stay put.
//
// We act only when there's a real keyboard inset (layout − visual height); small
// deltas from the address bar hiding/showing are ignored, so normal scrolling
// keeps the surface's CSS height (100svh / 100dvh). Restoring the height to ""
// hands control back to that CSS — so callers must set their fallback height via
// a class, not an inline style. No-ops where `visualViewport` is unavailable.
//
// `enabled` lets a caller whose element mounts conditionally re-run the effect
// once it's actually in the DOM.
const KEYBOARD_MIN_INSET = 80;

export function useKeyboardViewport(
  ref: RefObject<HTMLElement | null>,
  enabled = true,
): void {
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const el = ref.current;
    if (!enabled || !vv || !el) return;

    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const node = ref.current;
        if (!node) return;
        const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        if (inset > KEYBOARD_MIN_INSET) {
          node.style.height = `${vv.height}px`;
          node.style.top = `${vv.offsetTop}px`;
        } else {
          node.style.height = "";
          node.style.top = "";
        }
      });
    };

    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      el.style.height = "";
      el.style.top = "";
    };
  }, [ref, enabled]);
}
