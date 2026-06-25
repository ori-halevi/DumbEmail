// Per-account throttle for expensive routes (each opens a real IMAP/SMTP
// connection). This is SEPARATE from the global per-IP limit in middleware:
// that one bounds a noisy network source, this one bounds a single authenticated
// account so one user can't pile hundreds of sync/send jobs behind the per-account
// lock (an unbounded promise chain + upstream connection pressure).
import { NextResponse } from "next/server";
import { consume, type RateLimitRule } from "./rate-limit";

export function accountRateLimit(
  accountId: string,
  bucket: string,
  rule: RateLimitRule,
): NextResponse | null {
  const r = consume(`${bucket}:${accountId}`, rule);
  if (r.ok) return null;
  return NextResponse.json(
    { error: "יותר מדי בקשות. נסו שוב בעוד רגע." },
    { status: 429, headers: { "Retry-After": String(r.retryAfterSec) } },
  );
}
