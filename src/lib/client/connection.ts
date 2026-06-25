"use client";

// A tiny global connectivity store. "Online" flips false when either the browser
// fires an `offline` event OR an API fetch fails at the network layer (a weak /
// dropped connection), and flips back true the moment any request succeeds again.
// Components subscribe with `useOnline()` to show the offline banner and degrade
// gracefully instead of hitting a dead "no internet" wall.
import { useSyncExternalStore } from "react";

let online = typeof navigator !== "undefined" ? navigator.onLine : true;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** A request reached the server (any HTTP response) — the connection works. */
export function reportOnline(): void {
  if (!online) {
    online = true;
    emit();
  }
}

/** A request failed at the network layer (or the browser went offline). */
export function reportOffline(): void {
  if (online) {
    online = false;
    emit();
  }
}

// The browser's `online` event is unreliable (it fires for any interface, not
// actual reachability) and some screens don't poll — so a banner can get stuck
// "offline" after the connection recovers. When we *think* we're offline, probe
// a cheap endpoint on focus / tab-visible: any response means we're back.
async function recheck(): Promise<void> {
  if (online) return;
  try {
    await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(8000) });
    reportOnline(); // reached the server (any HTTP response) → connection works
  } catch {
    /* still unreachable — leave the banner up */
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", reportOnline);
  window.addEventListener("offline", reportOffline);
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void recheck();
  });
}

/** Subscribe to connectivity. SSR and first paint assume online (no banner flash). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => online,
    () => true,
  );
}
