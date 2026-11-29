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
// SECOND DETENT (optional `overpull`): once the reveal is FULLY open and the user
// keeps pulling, the extra distance accumulates in a separate `over` value (with
// added resistance, clamped to overpull.max). Cross overpull.threshold and release
// → `overpull.onFire()` runs. This is the "pull the drawer open, then pull again
// to sync" gesture: one continuous pull works too (drawer fills, then arms), but
// the natural rest after the first pull is drawer-open, so a second pull is the
// unambiguous sync trigger. `over` (0..max) and `overArmed` drive the live
// indicator (a spinner peeking from under the tabs as you arm it).
//
// We own the touch/wheel listeners natively + non-passive so we can preventDefault
// the native rubber-band while driving the reveal; horizontal moves are left to
// whatever else handles them (e.g. a swipe-between-tabs gesture).
export function usePullToReveal({
  scrollRef,
  scroller,
  height,
  enabled,
  frozen,
  overpull,
}: {
  scrollRef: React.RefObject<HTMLElement | null>;
  /**
   * Where the scroll POSITION lives, when it is not the element itself.
   *
   * In the Android app a list screen lets the document scroll (the phone's long
   * screenshot can only photograph a page that really scrolls — see
   * useDocumentScroll). The touches still land on the element, but its scrollTop
   * is frozen at 0, and an overscroll pull that trusted it would fire the drawer
   * from the middle of the list.
   */
  scroller?: () => HTMLElement | null;
  height: number;
  enabled: boolean;
  /**
   * Ignore the gesture, and leave whatever is showing exactly as it is.
   *
   * Different from `enabled: false`, which also SHUTS the drawer. While the
   * list is being multi-selected, a downward drag belongs to the selection
   * (see useDragSelect) — so this gesture must neither act on it nor tidy up
   * behind it: a drawer the person opened a moment ago should still be open
   * when they leave selection mode, and one they left shut should still be
   * shut.
   */
  frozen?: boolean;
  overpull?: { max: number; threshold: number; onFire: () => void };
}): {
  reveal: number;
  snapping: boolean;
  collapse: () => void;
  over: number;
  overArmed: boolean;
} {
  const [reveal, setRevealState] = useState(0);
  const [over, setOverState] = useState(0);
  const [snapping, setSnapping] = useState(false);
  const revealRef = useRef(0);
  const overRef = useRef(0);
  const frozenRef = useRef(frozen ?? false);
  frozenRef.current = frozen ?? false;
  const enabledRef = useRef(enabled);
  const heightRef = useRef(height);
  const overpullRef = useRef(overpull);
  enabledRef.current = enabled;
  heightRef.current = height;
  overpullRef.current = overpull;

  const overArmed = over > 0 && over >= (overpull?.threshold ?? Infinity);

  const set = useCallback((v: number, animate: boolean) => {
    revealRef.current = v;
    setSnapping(animate);
    setRevealState(v);
  }, []);
  const setOver = useCallback((v: number) => {
    overRef.current = v;
    setOverState(v);
  }, []);

  const collapse = useCallback(() => {
    if (overRef.current !== 0) setOver(0);
    if (revealRef.current !== 0) set(0, true);
  }, [set, setOver]);

  // Disabled (searching / nothing to reveal) → make sure it's shut.
  useEffect(() => {
    if (!enabled) {
      if (overRef.current !== 0) setOver(0);
      if (revealRef.current !== 0) set(0, false);
    }
  }, [enabled, set, setOver]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Touches land on the element; the position may belong to the page.
    const pos = (): HTMLElement => scroller?.() ?? el;
    const scrollTarget: HTMLElement | Window = pos() === el ? el : window;
    const RESIST = 0.5;
    const OVER_RESIST = 0.55; // the second detent is stiffer than the drawer pull
    const THRESH = 0.4; // fraction of `height` past which a release snaps open
    const PULL_START_PX = 6; // min downward travel before a pull is recognised
    const WHEEL_SETTLE_MS = 140; // idle after the last wheel tick → treat as release
    let startX = 0;
    let startY = 0;
    let startReveal = 0; // reveal height at touch start — so a pull CONTINUES from
    // where it is (already-open → stays open) instead of snapping back to 0.
    let pulling = false;
    let armed = false;
    let wheelTimer: ReturnType<typeof setTimeout> | null = null;

    // Split a proposed pull distance into the drawer (0..height) and, once that's
    // full and an overpull is configured, the stiffer second-detent `over` value.
    const drive = (proposed: number) => {
      const h = heightRef.current;
      const op = overpullRef.current;
      if (proposed <= h || !op) {
        set(Math.max(0, Math.min(h, proposed)), false);
        if (overRef.current !== 0) setOver(0);
      } else {
        set(h, false);
        setOver(Math.min(op.max, (proposed - h) * OVER_RESIST));
      }
    };

    const snapRelease = () => {
      const op = overpullRef.current;
      const fired = op && overRef.current >= op.threshold;
      if (overRef.current !== 0) setOver(0);
      set(revealRef.current >= heightRef.current * THRESH ? heightRef.current : 0, true);
      if (fired) op!.onFire();
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!enabledRef.current || frozenRef.current) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      // Continue from the drawer's current open amount (plus any over already held,
      // un-resisted so it tracks 1:1 as the finger moves on).
      startReveal = revealRef.current + (overRef.current > 0 ? overRef.current / OVER_RESIST : 0);
      pulling = false;
      armed = pos().scrollTop <= 0; // an overscroll only counts from the very top
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!enabledRef.current || frozenRef.current) return;
      const t = e.touches[0];
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;
      if (!pulling) {
        if (armed && pos().scrollTop <= 0 && dy > PULL_START_PX && Math.abs(dy) > Math.abs(dx)) {
          pulling = true;
        } else if (dy < 0 || Math.abs(dx) > Math.abs(dy)) {
          armed = false; // scrolling down or a horizontal swipe — not our gesture
          return;
        } else {
          return;
        }
      }
      e.preventDefault(); // suppress native rubber-band; we drive the reveal
      drive(startReveal + dy * RESIST);
    };
    const onTouchEnd = () => {
      if (!pulling) return;
      pulling = false;
      snapRelease();
    };
    const onWheel = (e: WheelEvent) => {
      if (!enabledRef.current) return;
      // Only at the very top, and only an overscroll-up (or collapsing a reveal).
      if (pos().scrollTop > 0 || (e.deltaY >= 0 && revealRef.current === 0 && overRef.current === 0))
        return;
      e.preventDefault();
      // Reconstruct a pre-resistance distance, nudge it, re-split through drive().
      const current = revealRef.current + (overRef.current > 0 ? overRef.current / OVER_RESIST : 0);
      drive(current - e.deltaY * RESIST);
      if (wheelTimer) clearTimeout(wheelTimer);
      wheelTimer = setTimeout(snapRelease, WHEEL_SETTLE_MS);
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
      const sc = pos();
      if (revealRef.current !== h || sc.scrollTop < h) return;
      const before = sc.scrollTop;
      flushSync(() => set(0, false));
      if (sc.scrollTop > before - h + 1) sc.scrollTop = before - h;
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollTarget.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      if (wheelTimer) clearTimeout(wheelTimer);
    };
  }, [scrollRef, scroller, set, setOver]);

  return { reveal, snapping, collapse, over, overArmed };
}
