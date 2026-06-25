// SSRF guard for server-initiated connections — the IMAP reachability probe on
// login (attacker-supplied host), link-preview unfurling, and avatar fetches
// (attacker-influenced via a target email's domain / BIMI TXT record). The shared
// rule: never open a connection whose target resolves to a private / loopback /
// link-local / reserved address, and re-check on every redirect hop.
//
// Residual risk: a hostname can rebind to a private IP between our DNS check and
// the fetch's own resolution (DNS rebinding). Pinning the validated IP would mean
// a custom undici dispatcher and breaks TLS SNI, so we accept that narrow window;
// blocking literal private targets + re-validating each redirect hop raises the
// bar substantially over the previous string-only check.
import dns from "node:dns/promises";
import net from "node:net";

/** Decode an IPv4 literal written in a non-dotted form (decimal `2130706433`,
 *  hex `0x7f000001`) into dotted-quad, so those bypasses are caught too. */
function decimalToIpv4(h: string): string | null {
  let n: number | null = null;
  if (/^\d{1,10}$/.test(h)) n = Number(h);
  else if (/^0x[0-9a-f]+$/i.test(h)) n = parseInt(h.slice(2), 16);
  if (n === null || !Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/** A private / loopback / link-local / reserved IPv4 literal we must never reach. */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // malformed → treat as unsafe
  }
  const [a, b] = parts;
  return (
    a === 0 || // 0.0.0.0/8 "this host"
    a === 10 || // 10/8 private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64/10 CGNAT
    (a === 169 && b === 254) || // link-local + cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12 private
    (a === 192 && b === 0) || // 192.0.0/24 + 192.0.2/24 reserved
    (a === 192 && b === 168) || // 192.168/16 private
    a >= 224 // multicast + reserved (224+)
  );
}

/** A private / loopback / link-local / unique-local IPv6 literal. */
function isPrivateIpv6(ip: string): boolean {
  const h = ip.toLowerCase();
  if (h === "::1" || h === "::") return true;
  if (h.startsWith("fe80")) return true; // link-local
  if (/^f[cd][0-9a-f]{2}:/.test(h) || h === "fc00" || h.startsWith("fc") || h.startsWith("fd")) {
    return true; // unique-local fc00::/7
  }
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

/** True for any literal IP (in any family) that lives in a non-public range. */
export function isPrivateIp(ip: string): boolean {
  const fam = net.isIP(ip);
  if (fam === 4) return isPrivateIpv4(ip);
  if (fam === 6) return isPrivateIpv6(ip);
  return true; // not a recognizable IP literal
}

/**
 * Decide a hostname from its STRING form alone — catches obvious local names and
 * IP literals (incl. decimal/hex IPv4 and bracketed IPv6) before any DNS work.
 * A real hostname returns false here and must still be DNS-resolved (see
 * `resolvesToPublicOnly`).
 */
export function isPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const bare = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  if (net.isIP(bare)) return isPrivateIp(bare);
  const dec = decimalToIpv4(bare);
  if (dec) return isPrivateIpv4(dec);
  return false;
}

/**
 * Resolve `hostname` and confirm it (and every A/AAAA it maps to) is public.
 * Returns false for local names, private literals, unresolvable names, or any
 * answer that includes a private address (defeats split-horizon / rebinding to a
 * private A record).
 */
export async function resolvesToPublicOnly(hostname: string): Promise<boolean> {
  if (isPrivateHostname(hostname)) return false;
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return true; // public literal, already validated above
  try {
    const results = await dns.lookup(bare, { all: true });
    if (!results.length) return false;
    return results.every((r) => !isPrivateIp(r.address));
  } catch {
    return false; // can't resolve → refuse to connect
  }
}

/**
 * fetch() that refuses private targets and re-validates the host on every
 * redirect hop (the host of the FIRST url is checked by the caller too, but we
 * re-check here so a 30x to an internal address is blocked). Throws on a blocked
 * target, a bad scheme, or too many hops — callers already treat a throw as a
 * miss. Pass an AbortSignal via `init.signal` for an overall timeout.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: { maxRedirects?: number } = {},
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 4;
  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = new URL(current);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new Error(`ssrf: blocked scheme ${u.protocol}`);
    }
    if (!(await resolvesToPublicOnly(u.hostname))) {
      throw new Error("ssrf: blocked non-public host");
    }
    const res = await fetch(current, { ...init, redirect: "manual" });
    const isRedirect = res.status >= 300 && res.status < 400;
    const location = res.headers.get("location");
    if (isRedirect && location) {
      // Drain the redirect response so the socket can be reused/closed.
      await res.body?.cancel().catch(() => {});
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("ssrf: too many redirects");
}
