// Resolve a real photo for an email address, server-side, from sources that need
// nothing installed on the other person's side — the whole point of the product.
// Chain (first hit wins): Gravatar → Libravatar → BIMI → Brandfetch → favicon.
//
// The chain is split into TWO PHASES along the privacy boundary, because the two
// halves are cached in different places (see the avatar route):
//   • PERSONAL (resolvePersonalAvatar): Gravatar → Libravatar. Keyed by the full
//     address, so it's private to one person — NEVER stored on the server; the
//     browser (OPFS) is its only cache. Tried first so we never stamp a domain
//     brand logo onto an individual who happens to share a corporate domain.
//   • DOMAIN (resolveDomainAvatar): BIMI → Brandfetch → favicon. A public brand
//     asset keyed by `@domain`, identical for everyone — the one thing the server
//     may cache (deduped instance-wide). Skipped for shared webmail hosts, where
//     a host logo (Gmail's "G") must never brand a person.
//
// All fetching is server-side: the user's browser never contacts Gravatar/the
// sender's domain, so this leaks no "email opened" signal and no recipient IP —
// it stays consistent with the remote-image blocking we do for message bodies.
import dns from "node:dns/promises";
import crypto from "node:crypto";
import { env } from "../env";
import { safeFetch } from "../security/ssrf";

export type AvatarSource = "bimi" | "gravatar" | "libravatar" | "brandfetch" | "favicon";

export interface ResolvedAvatar {
  source: AvatarSource;
  contentType: string;
  data: Buffer;
}

export interface ResolveOutcome {
  avatar: ResolvedAvatar | null;
  /** True if a source failed transiently (429 / 5xx / network / timeout) — the
   *  miss may be temporary, so the caller should cache it only briefly (and retry
   *  soon) rather than persist a negative for the full TTL. */
  transient: boolean;
}

/** Accumulates whether any probe failed in a way that's worth retrying soon. */
interface ResolveCtx {
  transient: boolean;
}

const FETCH_TIMEOUT_MS = 4000;
const MAX_BYTES = 512 * 1024; // cap a stored avatar blob at 512KB
const UA = "DumbEmail-Avatar/1.0 (+https://dumb3mail.qzz.io)";

/** Run a promise but give up after `ms`, resolving to null instead of hanging. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((res) => {
    const t = setTimeout(() => res(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        res(v);
      },
      () => {
        clearTimeout(t);
        res(null);
      },
    );
  });
}

/** GET an image URL, bounded by a timeout and a size cap. null on any failure;
 *  flags ctx.transient on 429 / 5xx / network errors so the caller can retry. */
async function fetchImage(
  url: string,
  accept: string,
  ctx: ResolveCtx,
): Promise<{ contentType: string; data: Buffer } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    // safeFetch blocks private targets + re-validates redirects. Matters most for
    // BIMI's `l=` URL, which comes from the target domain's own DNS TXT record.
    const res = await safeFetch(url, {
      signal: ctrl.signal,
      headers: { Accept: accept, "User-Agent": UA },
    });
    if (!res.ok) {
      // 429 (rate limit / quota) and 5xx are temporary; a 404 is a real "no logo".
      if (res.status === 429 || res.status >= 500) ctx.transient = true;
      return null;
    }
    const contentType = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!contentType.startsWith("image/")) return null;
    // Reject via the declared size first, then stream-read under a hard cap so a
    // lying/chunked response (e.g. a hostile BIMI `l=` host streaming gigabytes)
    // can't balloon memory before the size check — `arrayBuffer()` would buffer
    // the WHOLE body first. The 4s timeout alone doesn't bound a fast pipe.
    const declared = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
    const reader = res.body?.getReader();
    if (!reader) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return null;
      return { contentType, data: buf };
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_BYTES) {
          ctrl.abort(); // stop the download; we're over the cap
          return null;
        }
        chunks.push(Buffer.from(value));
      }
    }
    if (total === 0) return null;
    return { contentType, data: Buffer.concat(chunks) };
  } catch {
    ctx.transient = true; // network error or timeout/abort — worth retrying
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** BIMI: a domain publishes an authenticated brand logo (SVG) via DNS TXT. */
async function resolveBimi(domain: string, ctx: ResolveCtx): Promise<ResolvedAvatar | null> {
  const records = await withTimeout(dns.resolveTxt(`default._bimi.${domain}`), FETCH_TIMEOUT_MS);
  if (!records) return null;
  // Each record is split into chunks; join chunks, then join multiple records.
  const txt = records.map((chunks) => chunks.join("")).join(" ");
  const m = txt.match(/(?:^|[;\s])l\s*=\s*([^;\s]+)/i);
  if (!m) return null;
  const url = m[1].trim();
  if (!/^https:\/\//i.test(url)) return null;
  const img = await fetchImage(url, "image/svg+xml,image/*", ctx);
  // BIMI logos are SVG Tiny P/S; only accept SVG so we don't serve junk.
  if (!img || !/svg/i.test(img.contentType)) return null;
  return { source: "bimi", contentType: "image/svg+xml", data: img.data };
}

/** Gravatar: a personal photo keyed to the address. d=404 lets us fall through.
 *  Hash is SHA-256 (Gravatar's documented standard; MD5 is legacy). */
async function resolveGravatar(email: string, ctx: ResolveCtx): Promise<ResolvedAvatar | null> {
  const hash = crypto.createHash("sha256").update(email).digest("hex");
  const img = await fetchImage(`https://www.gravatar.com/avatar/${hash}?s=256&d=404`, "image/*", ctx);
  return img ? { source: "gravatar", contentType: img.contentType, data: img.data } : null;
}

/** Libravatar: Gravatar-compatible and email-keyed, but a superset (its own DB
 *  plus a Gravatar fallback) — catches people who registered only there. */
async function resolveLibravatar(email: string, ctx: ResolveCtx): Promise<ResolvedAvatar | null> {
  const hash = crypto.createHash("sha256").update(email).digest("hex");
  const img = await fetchImage(
    `https://seccdn.libravatar.org/avatar/${hash}?s=256&d=404`,
    "image/*",
    ctx,
  );
  return img ? { source: "libravatar", contentType: img.contentType, data: img.data } : null;
}

/** Brandfetch, high-res fresh brand logos by domain. Two backends; whichever is
 *  configured (Logo API client ID preferred, else Brand API key). */
async function resolveBrandfetch(domain: string, ctx: ResolveCtx): Promise<ResolvedAvatar | null> {
  if (env.brandfetchClientId) return resolveBrandfetchCdn(domain, env.brandfetchClientId, ctx);
  if (env.brandfetchApiKey) return resolveBrandfetchApi(domain, env.brandfetchApiKey, ctx);
  return null;
}

/** Logo API: a direct image CDN. fallback/404 makes a domain with no brand return
 *  404 so we chain on (without it, it serves a lettermark placeholder). We ask for
 *  the square *icon*, not the wide logo wordmark which looks bad in a circle.
 *  (URL form, 404 behaviour and our User-Agent were all verified live.) */
async function resolveBrandfetchCdn(
  domain: string,
  id: string,
  ctx: ResolveCtx,
): Promise<ResolvedAvatar | null> {
  const img = await fetchImage(
    `https://cdn.brandfetch.io/domain/${encodeURIComponent(domain)}/fallback/404/icon?c=${encodeURIComponent(id)}`,
    "image/*",
    ctx,
  );
  return img ? { source: "brandfetch", contentType: img.contentType, data: img.data } : null;
}

interface BrandLogoFormat {
  src?: string;
  format?: string;
}
interface BrandLogo {
  type?: string;
  theme?: string;
  formats?: BrandLogoFormat[];
}

/** Brand API: a richer JSON endpoint. We pull the asset list, pick the best
 *  square icon's image URL, then fetch its bytes (the src URLs are public CDN
 *  links). Unknown domains return 404, so we fall through cleanly. */
async function resolveBrandfetchApi(
  domain: string,
  key: string,
  ctx: ResolveCtx,
): Promise<ResolvedAvatar | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let logos: BrandLogo[] | undefined;
  try {
    const res = await fetch(`https://api.brandfetch.io/v2/brands/${encodeURIComponent(domain)}`, {
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": UA },
    });
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) ctx.transient = true; // quota/outage
      return null; // 404 "Invalid Domain Name" for unknown domains
    }
    logos = ((await res.json()) as { logos?: BrandLogo[] }).logos;
  } catch {
    ctx.transient = true;
    return null;
  } finally {
    clearTimeout(timer);
  }
  const src = pickBrandIcon(logos);
  if (!src) return null;
  const img = await fetchImage(src, "image/*", ctx);
  return img ? { source: "brandfetch", contentType: img.contentType, data: img.data } : null;
}

// Crisp vector first, then raster largest-to-smallest by quality.
const BRAND_FORMAT_RANK: Record<string, number> = { svg: 0, webp: 1, png: 2, jpeg: 3, jpg: 3 };

/** From a Brand API logos[] array, the best square-icon image URL: prefer a
 *  square `icon`, then `symbol`, then the wide `logo`; crisp vector format first;
 *  dark-theme (light-coloured) assets first since they sit on a colored avatar. */
function pickBrandIcon(logos: BrandLogo[] | undefined): string | null {
  if (!Array.isArray(logos)) return null;
  const rank = (f: string | undefined): number => BRAND_FORMAT_RANK[f ?? ""] ?? 9;
  for (const type of ["icon", "symbol", "logo"]) {
    const cands = logos.filter((l) => l.type === type && l.formats?.length);
    cands.sort((a, b) => Number(b.theme === "dark") - Number(a.theme === "dark"));
    for (const l of cands) {
      const best = (l.formats ?? [])
        .filter((f): f is BrandLogoFormat & { src: string } => typeof f.src === "string")
        .sort((a, b) => rank(a.format) - rank(b.format))[0];
      if (best) return best.src;
    }
  }
  return null;
}

/** Favicon: the sender domain's site icon — the last-resort brand source.
 *  DuckDuckGo 404s when it has none, so unknown domains fall through to initials. */
async function resolveFavicon(domain: string, ctx: ResolveCtx): Promise<ResolvedAvatar | null> {
  const img = await fetchImage(`https://icons.duckduckgo.com/ip3/${domain}.ico`, "image/*", ctx);
  return img ? { source: "favicon", contentType: img.contentType, data: img.data } : null;
}

// Consumer mailbox providers: here the domain is the *mailbox host*, not the
// person's brand, so its BIMI logo / favicon (e.g. Gmail's "G") must never be
// stamped onto an individual. For these, only a personal Gravatar counts —
// otherwise we fall through to initials.
const FREEMAIL = new Set<string>([
  "gmail.com", "googlemail.com",
  "yahoo.com", "yahoo.co.uk", "yahoo.co.il", "ymail.com", "rocketmail.com",
  "outlook.com", "outlook.co.il", "hotmail.com", "hotmail.co.uk", "hotmail.fr",
  "live.com", "msn.com", "passport.com",
  "icloud.com", "me.com", "mac.com",
  "aol.com",
  "proton.me", "protonmail.com", "pm.me",
  "gmx.com", "gmx.net", "gmx.de", "mail.com", "zoho.com",
  "yandex.com", "yandex.ru", "mail.ru",
  "fastmail.com", "hey.com", "tutanota.com", "tuta.io",
  "walla.com", "walla.co.il", "nana10.co.il", "012.net.il", "bezeqint.net",
  "qq.com", "163.com", "126.com", "naver.com",
]);

/** The domain part of an address (lowercased), or "" if it has none. */
export function avatarDomain(email: string): string {
  const addr = email.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  return at >= 0 ? addr.slice(at + 1) : "";
}

/** True when a domain can carry a meaningful brand logo (has a dot, isn't a
 *  shared webmail host). When false there is NO domain fallback — a personal
 *  miss is the final answer (and stays purely client-cached). */
export function hasDomainAvatar(domain: string): boolean {
  return domain.includes(".") && !FREEMAIL.has(domain);
}

/**
 * PERSONAL phase — the address-keyed sources (Gravatar → Libravatar). The result
 * is private to one person, so the privacy split keeps it OFF the server cache:
 * the relay resolves it ephemerally (protecting the user's IP from Gravatar) and
 * the browser is the only place it's persisted (OPFS). `transient` true means a
 * source failed temporarily (429/quota, 5xx, network) — don't persist a long
 * negative, retry soon.
 */
export async function resolvePersonalAvatar(email: string): Promise<ResolveOutcome> {
  const ctx: ResolveCtx = { transient: false };
  const addr = email.trim().toLowerCase();
  if (!addr) return { avatar: null, transient: false };
  const gravatar = await resolveGravatar(addr, ctx);
  if (gravatar) return { avatar: gravatar, transient: ctx.transient };
  const libravatar = await resolveLibravatar(addr, ctx);
  return { avatar: libravatar, transient: ctx.transient };
}

/**
 * DOMAIN phase — the domain-keyed sources (BIMI → Brandfetch → favicon). These
 * are PUBLIC brand assets, identical for every user of the domain, so they're the
 * one thing the server may cache (keyed by `@domain`, deduped instance-wide). No
 * personal address is involved. Call only when `hasDomainAvatar(domain)`.
 */
export async function resolveDomainAvatar(domain: string): Promise<ResolveOutcome> {
  const ctx: ResolveCtx = { transient: false };
  const bimi = await resolveBimi(domain, ctx); // crisp authenticated vector logo
  if (bimi) return { avatar: bimi, transient: ctx.transient };
  const brand = await resolveBrandfetch(domain, ctx); // high-res raster logo
  if (brand) return { avatar: brand, transient: ctx.transient };
  const favicon = await resolveFavicon(domain, ctx); // last-resort site icon
  return { avatar: favicon, transient: ctx.transient };
}
