"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

// WhatsApp-style "pull-to-reveal" at the TOP of a scroll area: an element kept
// fully hidden (height 0) until the user OVERSCROLLS past the top — a deliberate
// elastic pull (touch) or trackpad overscroll (wheel). A plain scroll-to-top
// never shows it; only pulling beyond the edge does.
//
// Returns the live reveal height in px (0..height) — render the hidden element
// inside a clipped box of that height — plus `snapping` (whether to animate the
// height, true right after release) and `collapse()` to force it shut (call it on
// navigation so a revealed entry never lingers open).
//
// We own the touch/wheel listeners natively + non-passive so we can preventDefault
// the native rubber-band while driving the reveal; horizontal moves are left to
// whatever else handles them (e.g. a swipe-between-tabs gesture).
export function usePullToReveal({
  scrollRef,
  height,
  enabled,
}: {
  scrollRef: React.RefObject<HTMLElement | null>;
  height: number;
  enabled: boolean;
}): { reveal: number; snapping: boolean; collapse: () => void } {
  const [reveal, setRevealState] = useState(0);
  const [snapping, setSnapping] = useState(false);
  const revealRef = useRef(0);
  const enabledRef = useRef(enabled);
  const heightRef = useRef(height);
  enabledRef.current = enabled;
  heightRef.current = height;

  const set = useCallback((v: number, animate: boolean) => {
    revealRef.current = v;
    setSnapping(animate);
    setRevealState(v);
  }, []);

  const collapse = useCallback(() => {
    if (revealRef.current !== 0) set(0, true);
  }, [set]);

  // Disabled (searching / nothing to reveal) → make sure it's shut.
  useEffect(() => {
    if (!enabled && revealRef.current !== 0) set(0, false);
  }, [enabled, set]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const RESIST = 0.5;
    const THRESH = 0.4; // fraction of `height` past which a release snaps open
    let startX = 0;
    let startY = 0;
    let startReveal = 0; // reveal height at touch start — so a pull CONTINUES from
    // where it is (already-open → stays open) instead of snapping back to 0.
    let pulling = false;
    let armed = false;
    let wheelTimer: ReturnType<typeof setTimeout> | null = null;

    const snapRelease = () =>
      set(revealRef.current >= heightRef.current * THRESH ? heightRef.current : 0, true);

    const onTouchStart = (e: TouchEvent) => {
      if (!enabledRef.current) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      startReveal = revealRef.current;
      pulling = false;
      armed = el.scrollTop <= 0; // an overscroll only counts from the very top
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!enabledRef.current) return;
      const t = e.touches[0];
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;
      if (!pulling) {
        if (armed && el.scrollTop <= 0 && dy > 6 && Math.abs(dy) > Math.abs(dx)) {
          pulling = true;
        } else if (dy < 0 || Math.abs(dx) > Math.abs(dy)) {
          armed = false; // scrolling down or a horizontal swipe — not our gesture
          return;
        } else {
          return;
        }
      }
      e.preventDefault(); // suppress native rubber-band; we drive the reveal
      // Continue from where the entry already was: pulling further when it's open
      // just keeps it pinned at full height (clamped) — no snap-back-then-grow.
      set(Math.max(0, Math.min(heightRef.current, startReveal + dy * RESIST)), false);
    };
    const onTouchEnd = () => {
      if (!pulling) return;
      pulling = false;
      snapRelease();
    };
    const onWheel = (e: WheelEvent) => {
      if (!enabledRef.current) return;
      // Only at the very top, and only an overscroll-up (or collapsing a reveal).
      if (el.scrollTop > 0 || (e.deltaY >= 0 && revealRef.current === 0)) return;
      e.preventDefault();
      set(Math.max(0, Math.min(heightRef.current, revealRef.current - e.deltaY * RESIST)), false);
      if (wheelTimer) clearTimeout(wheelTimer);
      wheelTimer = setTimeout(snapRelease, 140);
    };
    // Once the open entry has scrolled fully out of view, collapse it so a plain
    // scroll back to the top won't re-show it (a fresh overscroll pull does). We
    // remove it WITHOUT shifting the visible content: flushSync applies the height
    // change synchronously, then we detect whether the browser's scroll anchoring
    // already compensated (Chrome/Firefox) — and only adjust scrollTop ourselves
    // when it didn't (Safari has no anchoring), so it never jumps either way.
    const onScroll = () => {
      if (!enabledRef.current) return;
      const h = heightRef.current;
      if (revealRef.current !== h || el.scrollTop < h) return;
      const before = el.scrollTop;
      flushSync(() => set(0, false));
      if (el.scrollTop > before - h + 1) el.scrollTop = before - h;
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
      if (wheelTimer) clearTimeout(wheelTimer);
    };
  }, [scrollRef, set]);

  return { reveal, snapping, collapse };
}
