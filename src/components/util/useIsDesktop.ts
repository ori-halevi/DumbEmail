"use client";

import { useEffect, useState } from "react";

// The width at and above which we switch from the single-screen mobile flow to
// the desktop multi-pane shell. Kept in one place so the JS hook and any CSS
// breakpoints stay in lockstep.
export const DESKTOP_MIN_WIDTH = 1024;

/** Cookie the boot script stamps pre-paint so the server can render the correct
 *  (mobile vs desktop) layout for a returning user with no flash. 'd' = desktop. */
export const VIEWPORT_COOKIE = "de_vw";

// SSR has no window, so a width-dependent hook would mismatch hydration unless we
// seed it. The layout reads the de_vw cookie server-side and passes the result in
// as `initial`; the hook then upgrades to the live value on mount.
function useMediaQuery(query: string, initial: boolean): boolean {
  const [matches, setMatches] = useState(initial);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatches(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [query]);
  return matches;
}

/**
 * True at desktop widths (≥1024px). Drives the multi-pane shell layout.
 *
 * Pass `initial` from the server-read `de_vw` cookie to avoid a first-paint flash
 * for returning users; defaults to false (mobile) — the safe default that keeps
 * a first-ever visitor on the untouched mobile path until the media query
 * resolves on mount, and refreshes the cookie for next time.
 */
export function useIsDesktop(initial = false): boolean {
  const desktop = useMediaQuery(`(min-width: ${DESKTOP_MIN_WIDTH}px)`, initial);
  useEffect(() => {
    // Keep the boot cookie current so the next load SSRs the right layout.
    try {
      document.cookie = `${VIEWPORT_COOKIE}=${desktop ? "d" : "m"};path=/;max-age=31536000;SameSite=Lax`;
    } catch {
      /* cookies disabled — fall back to the mount-time correction, no-op */
    }
  }, [desktop]);
  return desktop;
}

/**
 * True only for a real pointer with genuine hover (mouse / trackpad), matching the
 * app's existing `@media (hover: hover)` convention. Use this to gate interaction
 * behaviours (Enter-to-send, cursor-driven affordances) rather than raw width, so
 * touch laptops / 2-in-1s keep the touch behaviour. Starts false (touch) on SSR.
 */
export function useHasFinePointer(): boolean {
  return useMediaQuery("(hover: hover) and (pointer: fine)", false);
}
