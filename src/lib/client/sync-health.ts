"use client";

// Client-side sync circuit breaker + honest status.
//
// In this app the BROWSER owns sync cadence: the server is zero-state (it keeps
// nothing and just runs one IMAP op per request), so when syncs start failing the
// client is the right place to back off — stop hammering a struggling relay/mailbox,
// keep serving the OPFS cache, and surface an honest status with a manual retry.
//
// This replaces two bad behaviors we hit in the wild:
//   • the retry STORM — the background poll fired every interval regardless, and each
//     doomed relay call kept a server-side IMAP op running even after the client
//     aborted at 90s, so staring at the screen piled up stuck work;
//   • the silent FOREVER-spinner — a failing sync surfaced nothing, so the user had
//     no idea anything was wrong or that they could retry.
//
// Mirrors connection.ts's external-store shape (no React context). connection.ts owns
// raw connectivity (the offline banner); this owns "is the sync itself healthy", which
// can be unhealthy even while online (a wedged mailbox, a slow relay, repeated 5xx).
import { useSyncExternalStore } from "react";

export interface SyncHealth {
  // True when the breaker is OPEN — repeated failures, so we're backing off. The UI
  // shows an honest "struggling to update" status + retry instead of a dead spinner.
  open: boolean;
  // Consecutive failed sync rounds (reset to 0 on the first success).
  consecutiveFailures: number;
  // Epoch ms when the next automatic attempt is allowed (0 when the breaker is closed).
  retryAt: number;
  // The last failure's message (for an honest status line); null once healthy.
  lastError: string | null;
  // The back-off is specifically a PROVIDER THROTTLE (server breaker tripped) — the UI
  // shows the calm "showing saved mail, updating slowly" framing rather than an error.
  throttled: boolean;
  // True while we're SOFT-pacing after a slow-but-successful round (no failure, just
  // a throttled/cold relay). The UI shows a calm amber "updating slowly" note so the
  // delay reads as "working" rather than "stuck"; clears on the next fast round.
  slow: boolean;
}

// Open the breaker only after a couple of failures, so a single transient blip
// doesn't nag the user. Back off exponentially from there, capped — a struggling
// mailbox gets pinged minute-ly at worst, not every poll interval.
const THRESHOLD = 2;
const BASE_MS = 8_000;
const MAX_MS = 5 * 60_000;

// Adaptive pacing for SLOW (not failed) syncs. When the provider throttles the
// relay's IP, rounds still succeed but take many seconds — and a fixed poll interval
// keeps firing into the throttle, making it worse. If a round takes longer than
// SLOW_MS, hold the next automatic sync until ~2× that duration (capped), so polling
// naturally paces to the server's speed. SILENT (no error UI — it's slow, not broken).
const SLOW_MS = 8_000;
const MAX_SLOW_MS = 3 * 60_000;

let consecutiveFailures = 0;
let retryAt = 0;
let slowUntil = 0;
let lastError: string | null = null;
let throttled = false;

const listeners = new Set<() => void>();
let openTimer: ReturnType<typeof setTimeout> | null = null;
let slowTimer: ReturnType<typeof setTimeout> | null = null;

// A stable snapshot object so useSyncExternalStore doesn't loop: rebuilt only when
// something actually changes, and `open` is folded in at rebuild time. A timer flips
// it closed exactly when the cooldown elapses (so the UI updates + the poll resumes).
const HEALTHY: SyncHealth = {
  open: false,
  consecutiveFailures: 0,
  retryAt: 0,
  lastError: null,
  throttled: false,
  slow: false,
};
let snapshot: SyncHealth = HEALTHY;

function now(): number {
  return Date.now();
}

function rebuild(): void {
  const open = retryAt > now();
  const slow = slowUntil > now();
  snapshot =
    !open && !slow && consecutiveFailures === 0 && lastError === null
      ? HEALTHY
      : { open, consecutiveFailures, retryAt, lastError, throttled: throttled && open, slow };
}

function emit(): void {
  for (const l of listeners) l();
}

function update(): void {
  rebuild();
  emit();
}

// Schedule a single emit at retryAt so `open` flips false the moment the cooldown
// ends — without it the breaker would stay visually "open" until the next unrelated
// re-render, and canSyncNow() would already allow a sync the UI hasn't reflected.
function armCloseTimer(): void {
  if (openTimer) clearTimeout(openTimer);
  const delay = retryAt - now();
  if (delay <= 0) return;
  openTimer = setTimeout(() => {
    openTimer = null;
    update(); // retryAt has now passed → snapshot.open recomputes to false
  }, delay);
}

// Mirror of armCloseTimer for the soft "slow" note: flip it off exactly when the
// pacing window ends, so the calm "updating slowly" banner doesn't linger past it.
function armSlowTimer(): void {
  if (slowTimer) clearTimeout(slowTimer);
  slowTimer = null;
  const delay = slowUntil - now();
  if (delay <= 0) return;
  slowTimer = setTimeout(() => {
    slowTimer = null;
    update(); // slowUntil has now passed → snapshot.slow recomputes to false
  }, delay);
}

/** A sync round completed cleanly — clear failure state. Pass the round's duration so
 *  a SLOW (throttled-but-working) round can space out the next poll, silently. */
export function recordSyncSuccess(durationMs = 0): void {
  consecutiveFailures = 0;
  retryAt = 0;
  lastError = null;
  throttled = false;
  if (openTimer) {
    clearTimeout(openTimer);
    openTimer = null;
  }
  // Pace the next automatic sync to ~2× a slow round (capped), so we stop hammering a
  // throttled mailbox. Surfaces as a calm amber "updating slowly" note (snapshot.slow),
  // not an error — the app is fine, the provider is just slow.
  slowUntil = durationMs > SLOW_MS ? now() + Math.min(durationMs * 2, MAX_SLOW_MS) : 0;
  armSlowTimer();
  update();
}

/** A sync round failed — count it and, past the threshold, open the breaker with an
 *  exponentially-growing cooldown. */
export function recordSyncFailure(err: unknown): void {
  consecutiveFailures += 1;
  slowUntil = 0; // a hard failure supersedes soft pacing — the breaker takes over
  if (slowTimer) {
    clearTimeout(slowTimer);
    slowTimer = null;
  }
  lastError = err instanceof Error && err.message ? err.message : "sync failed";
  // A provider-throttle back-off (server circuit breaker) is the calm case — the app
  // is fine, the provider is just slow; the UI says "showing saved mail" not "error".
  throttled = (err as { code?: string })?.code === "PROVIDER_THROTTLED";
  if (consecutiveFailures >= THRESHOLD) {
    const step = consecutiveFailures - THRESHOLD; // 0, 1, 2, …
    const cooldown = Math.min(BASE_MS * 2 ** step, MAX_MS);
    retryAt = now() + cooldown;
    armCloseTimer();
  }
  update();
}

/** May an automatic (poll/boot) sync run right now? False while the breaker is open
 *  and its cooldown hasn't elapsed — the gate that stops the retry storm. */
export function canSyncNow(): boolean {
  const t = now();
  return retryAt <= t && slowUntil <= t;
}

/** User asked to retry now: close the breaker so the next attempt runs immediately.
 *  Failure counters are kept, so if it fails again the backoff resumes where it left
 *  off (a held-down retry can't degrade into instant hammering). */
export function requestManualRetry(): void {
  const wasGated = retryAt !== 0 || slowUntil !== 0;
  slowUntil = 0; // a manual retry overrides soft pacing too
  retryAt = 0; // …and closes the breaker so the next attempt runs immediately
  if (openTimer) {
    clearTimeout(openTimer);
    openTimer = null;
  }
  if (slowTimer) {
    clearTimeout(slowTimer);
    slowTimer = null;
  }
  if (wasGated) update();
}

export function useSyncHealth(): SyncHealth {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
    () => HEALTHY,
  );
}
