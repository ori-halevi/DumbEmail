// Single edge choke point in front of every request. Three jobs, all "basic
// hardening" against abuse of a small self-hosted instance:
//   1. Rate limiting per client IP — blunts volumetric floods (DoS) and password
//      brute-forcing. Auth gets a much stricter budget because each attempt opens
//      a real upstream IMAP connection (see /api/auth/login).
//   2. Oversized-body rejection — a cheap Content-Length check so a giant payload
//      is turned away before any route handler streams it into memory.
//   3. Security headers on every response — clickjacking, MIME-sniffing, referrer
//      and HSTS protections for the app itself.
//
// Runs in the Edge runtime, so it stays dependency-free (Map + Date.now only).
import { NextResponse, type NextRequest } from "next/server";
import { consume, type RateLimitRule } from "@/lib/security/rate-limit";
import { getClientIp } from "@/lib/security/client-ip";

// ── Tunable limits (per client IP, per process) ──────────────────────────────
// Auth is the expensive, attack-prone path: every attempt verifies credentials
// against the user's real IMAP server. Throttle hard to slow brute-forcing and
// to stop a flood from exhausting upstream connections.
const AUTH_RULE: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 }; // 10 / 5 min
// Everything else under /api: a generous per-minute ceiling. Normal use (opening
// the app loads many avatars + sync/contacts calls in a burst) stays well under
// it; a flood (thousands/min) does not. A 429 here degrades gracefully — e.g. an
// avatar falls back to its initials circle.
const API_RULE: RateLimitRule = { limit: 600, windowMs: 60_000 }; // 600 / min

// Reject obviously oversized bodies up front. Comfortably above any real JSON
// payload the app sends (attachments go as base64, hence the headroom).
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB

const RATE_LIMIT_DISABLED =
  process.env.RATE_LIMIT_DISABLED === "1" ||
  process.env.RATE_LIMIT_DISABLED === "true";

function withSecurityHeaders(res: NextResponse, isHttps: boolean): NextResponse {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY"); // the app is never meant to be framed
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  );
  res.headers.set("X-DNS-Prefetch-Control", "off");
  // Only meaningful — and only safe — over HTTPS (the public Cloudflare URL).
  if (isHttps) {
    res.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains",
    );
  }
  return res;
}

function tooManyRequests(retryAfterSec: number, isHttps: boolean): NextResponse {
  const res = NextResponse.json(
    { error: "יותר מדי בקשות. נסו שוב בעוד רגע." },
    { status: 429 },
  );
  res.headers.set("Retry-After", String(retryAfterSec));
  return withSecurityHeaders(res, isHttps);
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const isHttps =
    req.headers.get("x-forwarded-proto") === "https" ||
    req.nextUrl.protocol === "https:";

  // 1) Body-size guard — header-only, before any handler reads the stream.
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    const res = NextResponse.json({ error: "הבקשה גדולה מדי." }, { status: 413 });
    return withSecurityHeaders(res, isHttps);
  }

  // 2) Rate limiting — only the API surface, and never the health probe (the
  //    Docker healthcheck hammers it from localhost and it leaks nothing).
  if (
    !RATE_LIMIT_DISABLED &&
    pathname.startsWith("/api/") &&
    pathname !== "/api/health"
  ) {
    const ip = getClientIp(req.headers);
    const isAuth = pathname.startsWith("/api/auth/login");
    const rule = isAuth ? AUTH_RULE : API_RULE;
    const result = consume(`${isAuth ? "auth" : "api"}:${ip}`, rule);

    if (!result.ok) return tooManyRequests(result.retryAfterSec, isHttps);

    const res = withSecurityHeaders(NextResponse.next(), isHttps);
    res.headers.set("X-RateLimit-Limit", String(result.limit));
    res.headers.set("X-RateLimit-Remaining", String(result.remaining));
    return res;
  }

  // 3) Everything else just gets the security headers.
  return withSecurityHeaders(NextResponse.next(), isHttps);
}

export const config = {
  // Run on every route EXCEPT Next's static asset pipeline and the icons — those
  // need neither throttling nor (re-)headering, and keeping them off this path
  // avoids overhead on static delivery.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon-.*\\.png).*)"],
};
