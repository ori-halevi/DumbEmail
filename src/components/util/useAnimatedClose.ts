"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Matches --dur-fast in globals.css (the exit half of the motion vocabulary).
export const EXIT_MS = 160;

/**
 * Let an overlay play its exit animation before it unmounts. The parent owns
 * whether it's open, so the overlay can't linger on its own. Instead, the paths
 * the overlay ITSELF triggers (backdrop tap, Esc, Back, ✕, drag-dismiss) go
 * through `requestClose`: it flags `closing` (put it on the root as
 * data-closing, and the .m-* classes play in reverse), then calls the real
 * onClose once the animation is done.
 *
 * A close the parent decides (a row picked, a confirm) still unmounts at once,
 * so the action it leads to is never held up behind an animation.
 */
export function useAnimatedClose(onClose: () => void): {
  closing: boolean;
  requestClose: () => void;
} {
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const requestClose = useCallback(() => {
    if (timer.current) return; // already on its way out
    setClosing(true);
    timer.current = setTimeout(() => onCloseRef.current(), EXIT_MS);
  }, []);

  return { closing, requestClose };
}
