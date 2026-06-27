"use client";

import { useEffect, useRef, type RefObject } from "react";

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
// The keyboard inset is purely `innerHeight − vv.height`. `vv.offsetTop` (how far
// the browser has *panned* the visual viewport up to reveal the focused composer)
// must NOT enter that sum: when the browser pans, offsetTop grows by roughly the
// keyboard height as vv.height shrinks by the same amount, so subtracting it
// cancels the inset to ~0 — the hook would no-op exactly when the keyboard is up,
// leaving the thread stranded behind it. We still pin `top` to offsetTop so the
// clamped surface aligns to the panned visual viewport for the frame before the
// browser settles the pan back to 0 (which it does once the composer fits).
//
// `onChange(open)` fires on each open↔closed transition so the caller can re-pin
// its scroll position (keep the latest message above the keyboard).
//
// `enabled` lets a caller whose element mounts conditionally re-run the effect
// once it's actually in the DOM.
const KEYBOARD_MIN_INSET = 80;

export function useKeyboardViewport(
  ref: RefObject<HTMLElement | null>,
  enabled = true,
  onChange?: (open: boolean) => void,
): void {
  // Keep the latest callback without re-subscribing the viewport listeners.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const el = ref.current;
    if (!enabled || !vv || !el) return;

    let frame = 0;
    let open = false;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const node = ref.current;
        if (!node) return;
        const inset = Math.max(0, window.innerHeight - vv.height);
        const nowOpen = inset > KEYBOARD_MIN_INSET;
        if (nowOpen) {
          node.style.height = `${vv.height}px`;
          node.style.top = `${vv.offsetTop}px`;
        } else {
          node.style.height = "";
          node.style.top = "";
        }
        if (nowOpen !== open) {
          open = nowOpen;
          onChangeRef.current?.(nowOpen);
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
