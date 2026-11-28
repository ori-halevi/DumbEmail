"use client";

import { useLayoutEffect, useRef } from "react";

/**
 * Animate a box from the height it had to the height it now has.
 *
 * For the one shape the motion vocabulary cannot express: a box of a known
 * height becoming a box of another known height, in the same place, with
 * nothing created or destroyed. The canned keyframes all say something
 * arrived — rising from off-screen, scaling up from a point — and the
 * expanded composer is the opposite claim: the field you were already typing
 * in got bigger. Only one of the two heights can be written in CSS, so both
 * are measured here instead (see the note in the Motion section of
 * globals.css).
 *
 * Call it with the element and whatever state changes its size. It measures
 * AFTER React has committed, so the new height is the real one, then plays
 * back from the old: growing is slower than shrinking, because a growth has
 * to be legible as a transformation while leaving should not keep anyone
 * waiting.
 */
export function useHeightMorph(
  ref: React.RefObject<HTMLElement | null>,
  trigger: unknown,
  { growMs = 320, shrinkMs = 170 }: { growMs?: number; shrinkMs?: number } = {},
) {
  const previous = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = previous.current;
    // The natural height at this moment — no inline height is set yet, and a
    // leftover one from an interrupted run is cleared first so this can never
    // measure its own animation.
    el.style.height = "";
    const to = el.offsetHeight;
    previous.current = to;
    // First render: nothing to come from, so nothing to play.
    if (from == null || from === to) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const ms = to > from ? growMs : shrinkMs;
    if (timer.current) clearTimeout(timer.current);
    el.style.overflow = "hidden";
    el.style.transition = "none";
    el.style.height = `${from}px`;
    // Read, to force the browser to accept the start height before the change
    // below — without it both assignments land in the same frame and the
    // element simply appears at its new size.
    void el.offsetHeight;
    el.style.transition = `height ${ms}ms var(--ease-out)`;
    el.style.height = `${to}px`;
    timer.current = setTimeout(() => {
      timer.current = null;
      // Let go of the fixed height: what is inside keeps changing size (a
      // palette row, a line of text) and a pinned height would clip it.
      el.style.height = "";
      el.style.overflow = "";
      el.style.transition = "";
    }, ms + 30);

    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [ref, trigger, growMs, shrinkMs]);

  // The height the box had BEFORE the next change, refreshed after every
  // commit — not only when the trigger moves, because the box grows and
  // shrinks as lines are typed into it and a height remembered from the last
  // expand is stale by the time of the next one. AFTER the effect above, on
  // purpose: layout effects run in source order, and recorded first it would
  // store the height the commit had just produced, leaving the morph with
  // nothing to animate from. Never while an animation is running, which would
  // record a frame of it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && timer.current == null) previous.current = el.offsetHeight;
  });
}
