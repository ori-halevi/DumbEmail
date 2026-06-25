// Resolve the genuine client IP from proxy headers.
//
// Behind a Cloudflare Tunnel the origin only ever sees the connection from
// cloudflared, so the real visitor IP arrives in `CF-Connecting-IP` — a header
// Cloudflare sets and OVERWRITES on every request, so a client can't forge it.
// That's why it's preferred over `X-Forwarded-For`, whose left-most entry is
// attacker-controllable when there's no trusted proxy in front.
//
// Falls back to the standard forwarded headers for other deployments, and to a
// shared "unknown" bucket for direct/local access (dev), where everyone is the
// same host anyway.
//
// SECURITY: forwarded headers are only trustworthy behind a proxy that OVERWRITES
// them (Cloudflare does, for cf-connecting-ip). If the origin is ever exposed
// directly — with no such proxy — a client can forge ANY of these to mint a fresh
// rate-limit bucket per spoofed value. Set TRUSTED_PROXY=none for that case: every
// request then shares the "unknown" bucket, so the limiter can't be evaded by
// header spoofing (at the cost of being global rather than per-IP).
export function getClientIp(headers: Headers): string {
  if ((process.env.TRUSTED_PROXY ?? "").trim().toLowerCase() === "none") {
    return "unknown";
  }
  const cf = headers.get("cf-connecting-ip");
  if (cf) return cf.trim();

  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  const real = headers.get("x-real-ip");
  if (real) return real.trim();

  return "unknown";
}
