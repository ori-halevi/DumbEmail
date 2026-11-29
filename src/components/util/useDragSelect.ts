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
  const painted = useRef(0);
  const onPaintRef = useRef(onPaint);
  onPaintRef.current = onPaint;

  useEffect(() => {
    const rowAt = (x: number, y: number): HTMLElement | null => {
      const el = document.elementFromPoint(x, y);
      return el instanceof Element ? el.closest<HTMLElement>("[data-select-id]") : null;
    };

    const move = (e: TouchEvent) => {
      if (!painting.current) return;
      const t = e.touches[0];
      if (!t) return;
      // The list must not scroll out from under the finger that is painting
      // it, and `touch-action` is decided when the gesture STARTS — by then
      // this gesture was still a press. A non-passive listener is the only
      // thing that can still say no here, which is why this is a native
      // listener and not an onTouchMove prop (React's are passive).
      e.preventDefault();
      const row = rowAt(t.clientX, t.clientY);
      const id = row?.dataset.selectId;
      if (!id) return;
      painted.current += 1;
      onPaintRef.current(id, row?.dataset.selectKind ?? "");
    };

    const end = () => {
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

    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, []);

  /** The long press has armed selection and the finger is still down. */
  const begin = useCallback(() => {
    painting.current = true;
    painted.current = 0;
  }, []);

  return { begin };
}
