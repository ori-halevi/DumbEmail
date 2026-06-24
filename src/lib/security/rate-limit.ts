// In-memory fixed-window rate limiter. Deliberately dependency-free and uses
// only `Map` + `Date.now()` so the SAME code runs in the Edge runtime
// (middleware) and the Node runtime (route handlers).
//
// Single-instance by design: counters live in this process's memory, which is
// exactly right for the monolith Docker deploy (one container behind a
// Cloudflare Tunnel). If this ever scales to multiple replicas the counts would
// be per-replica — swap `store` for a shared Redis/Upstash backend then; the
// `consume()` signature stays the same.

export interface RateLimitRule {
  /** Max requests allowed within one window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  /** False once the caller has exceeded `limit` within the current window. */
  ok: boolean;
  /** Requests left in the window (0 when blocked). */
  remaining: number;
  limit: number;
  /** Seconds until the window resets — feed straight into a `Retry-After` header. */
  retryAfterSec: number;
}

interface Bucket {
  count: number;
  /** Epoch ms at which this window rolls over and the count resets. */
  resetAt: number;
}

const store = new Map<string, Bucket>();

// Cap on tracked keys. A flood from many spoofed/unique sources would otherwise
// grow the map without bound — a memory-exhaustion vector in its own right. When
// we blow past the cap we drop everything (counters reset, i.e. fail-open) rather
// than let the limiter itself become the DoS.
const MAX_KEYS = 50_000;
const SWEEP_INTERVAL_MS = 60_000;
let lastSweep = 0;

/** Drop expired buckets so idle keys don't accumulate. Cheap, runs at most once
 *  per SWEEP_INTERVAL_MS regardless of traffic. */
function sweep(now: number): void {
  for (const [key, bucket] of store) {
    if (bucket.resetAt <= now) store.delete(key);
  }
  if (store.size > MAX_KEYS) store.clear();
}

/**
 * Record one hit against `key` and report whether it's allowed. The window is
 * fixed: the first hit opens a window of `rule.windowMs`, and the count resets
 * the moment that window elapses.
 */
export function consume(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): RateLimitResult {
  if (now - lastSweep > SWEEP_INTERVAL_MS) {
    lastSweep = now;
    sweep(now);
  }

  let bucket = store.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + rule.windowMs };
    store.set(key, bucket);
  }
  bucket.count += 1;

  const ok = bucket.count <= rule.limit;
  return {
    ok,
    remaining: Math.max(0, rule.limit - bucket.count),
    limit: rule.limit,
    retryAfterSec: ok ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}
