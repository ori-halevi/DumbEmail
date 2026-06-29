"use client";

// A tiny haptic tap to make touch actions feel physical (a reaction landing, a
// long-press selecting, a message sending). Supported on Android Chrome; a no-op
// everywhere else (iOS Safari has no Vibration API), so it's always safe to call.
export function haptic(pattern: number | number[] = 12): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    /* some browsers throw if called outside a user gesture — ignore */
  }
}
