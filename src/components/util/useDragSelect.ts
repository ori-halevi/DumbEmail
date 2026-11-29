"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Drag-select: the long press that armed multi-select keeps selecting while
 * the finger moves on.
 *
 * The gesture people already know from the photo gallery — hold one row to
 * start, then slide down the list and everything under the finger joins the
 * selection. It costs nothing to discover (the finger is already down) and
 * replaces a tap per row, which is the whole difference between picking three
 * chats and picking thirty.
 *
 * Only ADDS. Sliding back over a row does not take it off again: a paint
 * stroke that could also erase makes the end of the gesture a guess, and the
 * tap that was always there is still the way to drop one.
 *
 * Touch only, deliberately. The mouse has a selection gesture of its own here
 * (right-click → the row menu), and a click-drag over a list is how people
 * expect to scroll it on a trackpad.
 *
 * The host marks each row with `data-select-id` (and optionally
 * `data-select-kind`), and calls `begin()` the moment the long press enters
 * selection mode.
 */
export function useDragSelect(onPaint: (id: string, kind: string) => void) {
  const painting = useRef(false);
  const traceRef = useRef<(line: string) => void>(() => {});
  const painted = useRef(0);
  // Where the finger is now, and the list it is painting — both needed by the
  // edge scroll, which runs between touch events rather than during them.
  const at = useRef<{ x: number; y: number } | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const frame = useRef(0);
  const onPaintRef = useRef(onPaint);
  onPaintRef.current = onPaint;

  useEffect(() => {
    // A short trace of the gesture, on debuggable builds only. A drag that
    // does not paint says nothing from the outside: this is the difference
    // between "the touch stream stopped" and "the row was not found".
    const debuggable =
      typeof document !== "undefined" && document.documentElement.dataset.debuggable === "1";
    const w = window as unknown as { __dragTrace?: string[] };
    const trace = (line: string) => {
      if (!debuggable) return;
      w.__dragTrace = w.__dragTrace ?? [];
      if (w.__dragTrace.length > 60) w.__dragTrace.shift();
      w.__dragTrace.push(`${Math.round(performance.now())} ${line}`);
    };
    traceRef.current = trace;

    const rowAt = (x: number, y: number): HTMLElement | null => {
      const el = document.elementFromPoint(x, y);
      return el instanceof Element ? el.closest<HTMLElement>("[data-select-id]") : null;
    };

    /** The scrolling list a row lives in. */
    const scrollerOf = (row: HTMLElement): HTMLElement | null => {
      for (let n: HTMLElement | null = row; n; n = n.parentElement) {
        const style = getComputedStyle(n);
        if (/auto|scroll/.test(style.overflowY) && n.scrollHeight > n.clientHeight + 4) return n;
      }
      return null;
    };

    /**
     * Scroll the list while the finger sits near its edge.
     *
     * Without this the gesture ends at the bottom of the screen: the finger
     * runs out of rows, every sample finds nothing, and selecting more than
     * one screenful means lifting, scrolling, and starting again — which is
     * the thing this gesture exists to avoid. Speed grows with how far INTO
     * the edge the finger is, so resting just inside it creeps and pushing to
     * the very edge runs.
     */
    // The numbers come from how this gesture is done elsewhere, not from
    // taste: Android's drag-select uses a fixed edge strip (56dp in its own
    // sample), and the drag-and-drop guides describe the speed as an easing
    // that "exponentially increase[s] the rate of acceleration the closer we
    // move towards the edge", reaching its maximum "a small distance from the
    // true edge". So: a 56px strip, grown a little on tall lists and capped
    // at a quarter of the box so a short list is not all hotspot; a squared
    // ramp; and full speed over the last fifth, where a finger at the very
    // edge means "go".
    const EDGE_MIN = 56;
    const MAX_STEP = 18;
    const tick = () => {
      frame.current = 0;
      const box = scroller.current;
      const point = at.current;
      if (!painting.current || !box || !point) return;
      const r = box.getBoundingClientRect();
      const edge = Math.min(Math.max(EDGE_MIN, r.height * 0.12), r.height * 0.25);
      const fromTop = point.y - r.top;
      const fromBottom = r.bottom - point.y;
      const depth = fromTop < edge ? (edge - fromTop) / edge : fromBottom < edge ? (edge - fromBottom) / edge : 0;
      // Squared, then flat over the last fifth: gentle where the finger is
      // only near the edge, and at full speed once it is on it.
      const ramp = depth <= 0 ? 0 : depth >= 0.8 ? 1 : depth * depth;
      let step = Math.ceil(ramp * MAX_STEP);
      if (step > 0 && fromTop < edge) step = -step;
      if (step !== 0) {
        const before = box.scrollTop;
        box.scrollTop = before + step;
        // Rows moved under a finger that did not: whatever is there now is
        // being pointed at, so paint it.
        if (box.scrollTop !== before) paintAt(point.x, point.y);
      }
      frame.current = requestAnimationFrame(tick);
    };

    const paintAt = (x: number, y: number) => {
      const row = rowAt(x, y);
      const id = row?.dataset.selectId;
      if (!id) return;
      painted.current += 1;
      onPaintRef.current(id, row?.dataset.selectKind ?? "");
    };

    const move = (e: TouchEvent) => {
      if (!painting.current) {
        trace(`move ignored (not painting), cancelable=${e.cancelable}`);
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      // The list must not scroll out from under the finger that is painting
      // it, and `touch-action` is decided when the gesture STARTS — by then
      // this gesture was still a press. A non-passive listener is the only
      // thing that can still say no here, which is why this is a native
      // listener and not an onTouchMove prop (React's are passive).
      e.preventDefault();
      at.current = { x: t.clientX, y: t.clientY };
      const row = rowAt(t.clientX, t.clientY);
      const id = row?.dataset.selectId;
      trace(`move y=${Math.round(t.clientY)} cancelable=${e.cancelable} row=${id ?? "none"}`);
      // The list this gesture is painting, learned from the first row it
      // finds — the finger may well leave the rows later, which is exactly
      // when the edge scroll has to know where to push.
      if (row && !scroller.current) scroller.current = scrollerOf(row);
      if (!frame.current) frame.current = requestAnimationFrame(tick);
      if (!id) return;
      painted.current += 1;
      onPaintRef.current(id, row?.dataset.selectKind ?? "");
    };

    const end = (e: Event) => {
      trace(`${e.type} painting=${painting.current} painted=${painted.current}`);
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      at.current = null;
      scroller.current = null;
      if (!painting.current) return;
      painting.current = false;
      if (painted.current === 0) return;
      painted.current = 0;
      // Eat the click the browser may synthesize on whichever row the finger
      // happened to leave: in selection mode a tap TOGGLES, so without this
      // the last row painted would come straight back off. Capture phase, one
      // click, and dropped shortly after in case no click ever comes (a
      // prevented touchmove usually suppresses it).
      const swallow = (ev: Event) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 400);
    };

    const startTrace = (e: TouchEvent) => trace(`touchstart y=${Math.round(e.touches[0]?.clientY ?? -1)}`);
    document.addEventListener("touchstart", startTrace, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      document.removeEventListener("touchstart", startTrace);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, []);

  /** The long press has armed selection and the finger is still down. */
  const begin = useCallback(() => {
    painting.current = true;
    painted.current = 0;
    traceRef.current("begin");
  }, []);

  return { begin };
}
