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
// Headroom for a multipart send/compose carrying up to the ~18MB attachment cap as
// RAW parts (no base64 bloat) plus the thread-context envelope. base64-in-JSON used
// to push ~12MB of files past the old 16MB ceiling and 400 the send.
const MAX_BODY_BYTES = 24 * 1024 * 1024; // 24 MB

const RATE_LIMIT_DISABLED =
  process.env.RATE_LIMIT_DISABLED === "1" ||
  process.env.RATE_LIMIT_DISABLED === "true";

const IS_DEV = process.env.NODE_ENV !== "production";

// The zero-state model holds the user's real mailbox credentials in the BROWSER
// (creds.ts). That makes XSS exfiltration the single highest-impact threat: one
// injected script could ship every logged-in account's password to an attacker.
// A nonce-based CSP is the primary mitigation — only scripts we explicitly nonce
// (Next's own bundles + the boot script) may run, so injected inline JS is inert.
//
// Directive rationale (every allowance is load-bearing, nothing is blanket):
//   script-src   nonce + 'self' for our bundles; 'wasm-unsafe-eval' so the OPFS
//                SQLite WASM can compile. ('unsafe-eval' only in dev for HMR.)
//   style-src    'unsafe-inline' — React/Next inject inline styles and sanitized
//                email HTML carries inline `style=` attributes (the iframe srcdoc
//                inherits this policy).
//   img-src      https/data/blob — avatars (remote logos), opted-in remote email
//                images, and blob: URLs for relay-fetched attachments/inline cid.
//   media-src    'self' blob: — blob: URLs for relay-fetched audio/video attachments
//                (without it these fall back to default-src 'self' and are blocked).
//   connect-src  'self' — every relay call is same-origin (ws: in dev for HMR).
//   worker-src   'self' blob: — the OPFS DB worker (bundled chunk, sometimes blob).
//   frame-src    'self' — the "show original" srcdoc iframe.
//   frame-ancestors/object-src/base-uri/form-action locked down.
function buildCsp(nonce: string): string {
  const scriptExtra = IS_DEV ? " 'unsafe-eval'" : "";
  const connectExtra = IS_DEV ? " ws: wss:" : "";
  return [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'${scriptExtra}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: https:`,
    `media-src 'self' blob:`,
    `font-src 'self' data:`,
    `connect-src 'self'${connectExtra}`,
    `worker-src 'self' blob:`,
    `frame-src 'self'`,
    `manifest-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ].join("; ");
}

function withSecurityHeaders(
  res: NextResponse,
  isHttps: boolean,
  csp?: string,
): NextResponse {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY"); // the app is never meant to be framed
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  );
  res.headers.set("X-DNS-Prefetch-Control", "off");
  if (csp) res.headers.set("Content-Security-Policy", csp);
  // Only meaningful — and only safe — over HTTPS (the public Cloudflare URL).
  if (isHttps) {
    res.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains",
    );
  }
  return res;
}

// Defense-in-depth CSRF guard for state-changing API calls. The session cookie is
// already SameSite=Lax (which blocks classic cross-site form POSTs), but the
// irreversible routes (account/wipe, auth/forget, admin DELETE) warrant an
// explicit same-origin check too. We trust Sec-Fetch-Site when the browser sends
// it (every modern browser does); otherwise fall back to comparing the Origin
// host. A request with NEITHER header is a non-browser client (no ambient cookie
// auth can be forged cross-site), so it's allowed — CSRF is a browser-only threat.
function isCrossSite(req: NextRequest): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.get("host");
  } catch {
    return true;
  }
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

  // A fresh per-request nonce for the CSP. Set it on the FORWARDED request headers
  // too: Next reads the nonce from the request-side CSP header and stamps it onto
  // its own inline/bootstrap scripts, and layout.tsx reads `x-nonce` to stamp the
  // theme boot script. Response + request nonce must be the same value (they are —
  // one generation per invocation), or the browser rejects those scripts.
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const nextWithCsp = (): NextResponse =>
    NextResponse.next({ request: { headers: requestHeaders } });

  // 1) Body-size guard — header-only, before any handler reads the stream.
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    const res = NextResponse.json({ error: "הבקשה גדולה מדי." }, { status: 413 });
    return withSecurityHeaders(res, isHttps, csp);
  }

  // 1b) Same-origin guard for state-changing API requests (CSRF defense-in-depth).
  //     GET/HEAD/OPTIONS are safe/idempotent and never gated. Skip /api/health.
  if (
    pathname.startsWith("/api/") &&
    pathname !== "/api/health" &&
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    req.method !== "OPTIONS" &&
    isCrossSite(req)
  ) {
    const res = NextResponse.json({ error: "cross-site request blocked" }, { status: 403 });
    return withSecurityHeaders(res, isHttps, csp);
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

    const res = withSecurityHeaders(nextWithCsp(), isHttps, csp);
    res.headers.set("X-RateLimit-Limit", String(result.limit));
    res.headers.set("X-RateLimit-Remaining", String(result.remaining));
    return res;
  }

  // 3) Everything else (incl. page navigations) gets the security headers + CSP,
  //    forwarding the nonce so Next can stamp its scripts.
  return withSecurityHeaders(nextWithCsp(), isHttps, csp);
}

export const config = {
  // Run on every route EXCEPT Next's static asset pipeline and the icons — those
  // need neither throttling nor (re-)headering, and keeping them off this path
  // avoids overhead on static delivery.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon-.*\\.png).*)"],
};
