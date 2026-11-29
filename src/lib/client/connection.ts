"use client";

// A tiny global connectivity store, with THREE states rather than two.
//
// "offline" means what it says: the network is unreachable, we are serving saved
// data, and the person's own Wi-Fi/data is the thing to look at.
//
// "stalled" is the state this app needs that a website never did. In the Android
// build the app IS its own server — the page is served from 127.0.0.1 — so a
// fetch that fails to CONNECT is not a network problem at all. It means the
// in-app server stopped answering. Reporting that as "no connection" sent the
// person to check their Wi-Fi (which is fine) and blame their provider, while the
// one thing that would actually help — close the app and open it again — is the
// one thing the message never mentioned. See lessons-learned.md §13.
//
// Telling the two apart from inside the page comes down to ONE honest signal:
//   • the fetch could not connect (TypeError) → nothing is listening → stalled
//   • the fetch timed out (TimeoutError)      → something accepted the request
//     and took too long, which on a phone is almost always slow IMAP over a bad
//     network, not a dead server → offline
// A wedged-but-listening server also times out, so "stalled" is deliberately the
// narrower claim: we only say it when we are sure.
import { useSyncExternalStore } from "react";
import { isNativeShell } from "./shell";

export type ConnState = "online" | "offline" | "stalled";

let state: ConnState =
  typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "online";
const listeners = new Set<() => void>();

function set(next: ConnState): void {
  if (state === next) return;
  state = next;
  for (const l of listeners) l();
}

/** A request reached the server (any HTTP response) — everything works. */
export function reportOnline(): void {
  set("online");
}

/** The network is unreachable (or the browser said so). */
export function reportOffline(): void {
  set("offline");
}

/**
 * The in-app server stopped answering. Native only — in a browser a refused
 * connection really is a network/host problem, and "reopen the app" would be
 * nonsense advice.
 */
export function reportStalled(): void {
  set(isNativeShell() ? "stalled" : "offline");
}

/**
 * Classify a failed fetch and flip the banner accordingly.
 *
 * THE DETAIL GOES TO THE LOG, NOT THE SCREEN. The person is told the one thing
 * they can act on ("the app got stuck, reopen it"); the log line carries what
 * actually happened, so a report of "it said the app got stuck" can be traced
 * without guessing: `adb logcat | grep '\[conn\]'`.
 */
export function reportRequestFailure(e: unknown, url: string): void {
  // Read `name` off the object rather than through `instanceof Error`: a fetch
  // timeout rejects with a DOMException, which is NOT guaranteed to be an Error
  // in every runtime. Losing the name there would silently flip a timeout into
  // "stalled" and tell the person to reopen a perfectly healthy app.
  const named = typeof e === "object" && e !== null ? (e as { name?: unknown; message?: unknown }) : null;
  const name = named?.name != null ? String(named.name) : typeof e;
  const message = named?.message != null ? String(named.message) : String(e);
  // AbortSignal.timeout() rejects with a TimeoutError; a deliberate cancel gives
  // an AbortError. Neither means "nothing is listening".
  const timedOut = name === "TimeoutError" || name === "AbortError";
  const native = isNativeShell();
  const stalled = native && !timedOut;

  console.error(
    `[conn] fetch failed → ${stalled ? "STALLED (in-app server not answering)" : "OFFLINE (network)"}` +
      ` · url=${url} · shell=${native ? "native" : "web"}` +
      ` · ${timedOut ? "timed out (request was accepted, no reply in time)" : "could not connect"}` +
      ` · ${name}: ${message}`,
  );

  if (stalled) reportStalled();
  else reportOffline();
}

// The browser's `online` event is unreliable (it fires for any interface, not
// actual reachability) and some screens don't poll — so a banner can get stuck
// after the connection recovers. When we *think* something is wrong, probe a
// cheap endpoint on focus / tab-visible: any response means we're back.
//
// This matters more in the native build than it did on the web: the foreground
// service can restart a dead node process on its own, so a "stalled" banner has
// to be able to clear itself rather than outlive the problem.
async function recheck(): Promise<void> {
  if (state === "online") return;
  try {
    await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(8000) });
    reportOnline(); // reached the server (any HTTP response) → it's alive
  } catch (e) {
    // Still unreachable — leave the banner up, but keep the reason current: a
    // node process that died while we were away turns an "offline" banner into
    // a "stalled" one here, which is the whole point of probing.
    reportRequestFailure(e, "/api/health");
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

/** The current state, for code that isn't a component (and for the self-test). */
export function getConnState(): ConnState {
  return state;
}

/** Subscribe to connectivity. SSR and first paint assume online (no banner flash). */
export function useConnState(): ConnState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => "online",
  );
}

/** Convenience for the many callers that only care "is anything wrong". */
export function useOnline(): boolean {
  return useConnState() === "online";
}
