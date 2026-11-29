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
 * IT IS A RANGE, NOT A TRAIL. What the gesture means is "from the row I held
 * to the row I am on now", so dragging BACK takes rows off again — the
 * correction for overshooting by two, made with the finger already down
 * instead of by lifting and tapping them away one at a time. A stroke that
 * could only grow was unforgiving in the one moment it is most likely to go
 * too far.
 *
 * AND IT HAS A DIRECTION, taken from the row the press landed on: hold one
 * that is NOT selected and the stroke selects; hold one that IS and the same
 * stroke clears, so taking back twenty is the same gesture as taking twenty.
 * The row under the finger answers "what am I doing" before the finger has
 * moved, which is why the rule is that row's state and not a mode somewhere
 * else.
 *
 * Rows that were already selected before the drag began are never touched:
 * only what this gesture added can this gesture take back.
 *
 * Touch only, deliberately. The mouse has a selection gesture of its own here
 * (right-click → the row menu), and a click-drag over a list is how people
 * expect to scroll it on a trackpad.
 *
 * ---------------------------------------------------------------------------
 * THE WHOLE GESTURE, IN THE ORDER IT WAS ASKED FOR
 *
 * This list is the specification, not a summary of the code. It took several
 * rounds on a real phone to arrive at, and every line of it is something that
 * was missing once and had to be reported. A new list that gets this gesture
 * (search results are the obvious next one) owes the person ALL of it — half
 * of it reads as a broken version of a gesture they already know.
 *
 *  1. A long press selects the row it landed on AND arms selection mode. The
 *     stroke then continues from the finger that is already down — there is
 *     no second gesture to learn and nothing to discover.
 *  2. It works on THE WHOLE ROW, not only on the selection circle. This was
 *     the first thing reported twice, and on Android it needs
 *     `draggable={false}` + `.row-drag-none` on a row that is a link (see
 *     the checklist below) or the WebView takes the touch away.
 *  3. The stroke is a RANGE from the held row to the row under the finger,
 *     so bringing the finger BACK takes rows off again — the correction for
 *     overshooting, made without lifting.
 *  4. The stroke has a DIRECTION, read from the held row: hold an unselected
 *     row and the stroke selects; hold a SELECTED one and the same stroke
 *     clears. Undoing twenty is the same gesture as picking twenty.
 *  5. Rows that were already selected before the press are left alone. A
 *     stroke can only undo its own work.
 *  6. Near either edge of the list it SCROLLS, gently at the edge's outer
 *     limit and at full speed on it, and it keeps scrolling while the finger
 *     is held still — otherwise the gesture ends at one screenful, which is
 *     the case it exists for.
 *  7. Every competing pull gesture on that screen FREEZES while selection is
 *     on — and freezes as it is: a drawer the person opened stays open, one
 *     they left shut stays shut (`usePullToReveal`'s `frozen`, which is why
 *     that is a separate flag from `enabled`). A downward drag belongs to the
 *     selection now.
 *  8. One list at a time. The range is read inside the held row's own
 *     scrolling box, so the desktop's side-by-side panes can never form a
 *     range between them.
 *  9. Touch only (above).
 *
 * ADDING IT TO A NEW LIST
 *
 *  a. `const drag = useDragSelect({ onAdd, onRemove })` — onRemove must also
 *     leave selection mode when the last row goes, exactly as a tap-to-
 *     deselect would (`useMultiSelect.remove` already does).
 *  b. One handler for the press, used by every row:
 *       const wasSelected = selectMode && selected.has(id);
 *       if (selectMode) toggle(id); else enter(id);
 *       drag.begin(id, wasSelected ? "clear" : "select");
 *  c. `data-select-id={id}` on the ROW element (and `data-select-kind` where
 *     the host needs to tell row types apart), outermost — the finger lands
 *     on the whole row, not on the part that draws the text.
 *  d. If the row is a link or anything else Android can drag:
 *     `draggable={false}` and `className="row-drag-none …"`.
 *  e. Freeze the screen's other pull gestures on `selectMode`.
 *  f. Then ask the author to try it on the phone. Injected touches prove
 *     nothing about this gesture — all four of the defects above were found
 *     by a finger and none by a test.
 * ---------------------------------------------------------------------------
 *
 * The host marks each row with `data-select-id` (and optionally
 * `data-select-kind`), and calls `begin(id)` with the row the press landed on,
 * the moment selection is armed.
 */
export function useDragSelect({
  onAdd,
  onRemove,
}: {
  onAdd: (id: string, kind: string) => void;
  /** Take back one this gesture added — the finger has come back past it. */
  onRemove: (id: string) => void;
}) {
  const painting = useRef(false);
  const anchor = useRef<string | null>(null);
  /** What this stroke does to the rows it reaches. */
  const mode = useRef<"select" | "clear">("select");
  /** What this drag has added, so it can take back its own and nothing else. */
  const mine = useRef<Set<string>>(new Set());
  const traceRef = useRef<(line: string) => void>(() => {});
  const cbs = useRef({ onAdd, onRemove });
  cbs.current = { onAdd, onRemove };
  // Where the finger is now, and the list it is painting — both needed by the
  // edge scroll, which runs between touch events rather than during them.
  const at = useRef<{ x: number; y: number } | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const frame = useRef(0);
  /**
   * The list this stroke belongs to — the scrolling box the held row lives in.
   *
   * There can be more than one selectable list in the document at once (the
   * desktop shell shows the chats, the topics and the messages side by side),
   * and a range spanning two of them would be nonsense. Rows are therefore
   * read from inside this box rather than from the whole page.
   */
  const root = useRef<ParentNode | null>(null);
  const scopeFor = useRef<(id: string) => ParentNode>(() => document);

  useEffect(() => {
    // A short trace of the gesture, on debuggable builds only. A drag that
    // selects nothing says nothing from the outside: this is the difference
    // between "the touch stream stopped", "the row was not found" and "no
    // events ever came", which want three different fixes. It found the first
    // of them — Android cancelling the gesture because the row is a link.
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

    const rowsNow = (): HTMLElement[] =>
      Array.from((root.current ?? document).querySelectorAll<HTMLElement>("[data-select-id]"));

    const rowAt = (x: number, y: number): HTMLElement | null => {
      const el = document.elementFromPoint(x, y);
      return el instanceof Element ? el.closest<HTMLElement>("[data-select-id]") : null;
    };

    /**
     * Make the selection match "everything between the held row and this one".
     *
     * The rows are read from the DOM each time on purpose: that is their order
     * on screen, which is the order the finger is travelling through, and it
     * stays right while the list scrolls underneath.
     */
    const applyTo = (row: HTMLElement) => {
      const list = rowsNow();
      const a = list.findIndex((r) => r.dataset.selectId === anchor.current);
      const b = list.indexOf(row);
      if (a < 0 || b < 0) return;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let i = 0; i < list.length; i++) {
        const id = list[i].dataset.selectId;
        if (!id) continue;
        const inRange = i >= lo && i <= hi;
        if (inRange && !mine.current.has(id)) {
          mine.current.add(id);
          if (mode.current === "select") cbs.current.onAdd(id, list[i].dataset.selectKind ?? "");
          else cbs.current.onRemove(id);
        } else if (!inRange && mine.current.has(id)) {
          // Out of the range again: put it back the way this stroke found it.
          mine.current.delete(id);
          if (mode.current === "select") cbs.current.onRemove(id);
          else cbs.current.onAdd(id, list[i].dataset.selectKind ?? "");
        }
      }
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
     * one screenful means lifting, scrolling and starting again — the thing
     * this gesture exists to avoid.
     *
     * The numbers come from how this gesture is done elsewhere, not from
     * taste: Android's drag-select uses a fixed edge strip (56dp in its own
     * sample), and the drag-and-drop guides describe the speed as an easing
     * that "exponentially increase[s] the rate of acceleration the closer we
     * move towards the edge", reaching its maximum "a small distance from the
     * true edge". So: a 56px strip, grown a little on tall lists and capped at
     * a quarter of the box so a short list is not all hotspot; a squared ramp;
     * and full speed over the last fifth, where a finger at the very edge
     * means "go". It keeps scrolling while the finger is held still, as that
     * library puts it, "until you lift your finger".
     */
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
      const depth =
        fromTop < edge
          ? (edge - fromTop) / edge
          : fromBottom < edge
            ? (edge - fromBottom) / edge
            : 0;
      // Squared, then flat over the last fifth: gentle where the finger is
      // only near the edge, and at full speed once it is on it.
      const ramp = depth <= 0 ? 0 : depth >= 0.8 ? 1 : depth * depth;
      let step = Math.ceil(ramp * MAX_STEP);
      if (step > 0 && fromTop < edge) step = -step;
      if (step !== 0) {
        const before = box.scrollTop;
        box.scrollTop = before + step;
        // Rows moved under a finger that did not: whatever is there now is
        // what the range should reach to.
        const row = box.scrollTop !== before ? rowAt(point.x, point.y) : null;
        if (row) applyTo(row);
      }
      frame.current = requestAnimationFrame(tick);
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
      trace(
        `move y=${Math.round(t.clientY)} cancelable=${e.cancelable} row=${
          row?.dataset.selectId ?? "none"
        }`,
      );
      // The list this gesture is painting, learned from the first row it
      // finds — the finger may well leave the rows later, which is exactly
      // when the edge scroll has to know where to push.
      if (row && !scroller.current) scroller.current = scrollerOf(row);
      if (!frame.current) frame.current = requestAnimationFrame(tick);
      // Off the rows (past the end of the list, or over a section header): the
      // range stays where it was rather than collapsing to nothing.
      if (row) applyTo(row);
    };

    const end = (e: Event) => {
      trace(`${e.type} painting=${painting.current} added=${mine.current.size}`);
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      at.current = null;
      scroller.current = null;
      if (!painting.current) return;
      painting.current = false;
      const added = mine.current.size;
      mine.current = new Set();
      anchor.current = null;
      // Only the row the press itself took: nothing was dragged, so the click
      // that follows is an ordinary one and nobody should eat it.
      if (added <= 1) return;
      // Otherwise swallow the click the browser may synthesize on whichever
      // row the finger left: in selection mode a tap TOGGLES, so without this
      // the last row of the drag would come straight back off. Capture phase,
      // one click, and dropped shortly after in case no click ever comes (a
      // prevented touchmove usually suppresses it).
      const swallow = (ev: Event) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => document.removeEventListener("click", swallow, true), 400);
    };

    // `begin` runs from a React handler, outside this effect, and needs the
    // same notion of "which list is this" that the edge scroll uses.
    scopeFor.current = (id: string) => {
      const row = document.querySelector<HTMLElement>(`[data-select-id="${CSS.escape(id)}"]`);
      return (row && scrollerOf(row)) ?? document;
    };

    const startTrace = (e: TouchEvent) =>
      trace(`touchstart y=${Math.round(e.touches[0]?.clientY ?? -1)}`);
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

  /**
   * The long press has acted on this row and the finger is still down.
   *
   * `how` is what the press itself just did — select it, or clear it — and
   * every row the stroke reaches gets the same.
   */
  const begin = useCallback((id: string, how: "select" | "clear" = "select") => {
    painting.current = true;
    anchor.current = id;
    mode.current = how;
    root.current = scopeFor.current(id);
    // The held row counts as this gesture's own, so coming back to it leaves
    // the selection exactly as the press made it.
    mine.current = new Set([id]);
    traceRef.current(`begin ${how} ${id}`);
  }, []);

  return { begin };
}
