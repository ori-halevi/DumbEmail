// Resolve a real photo for an email address, server-side, from sources that need
// nothing installed on the other person's side — the whole point of the product.
// Chain (first hit wins): Gravatar → BIMI → favicon. Gravatar comes first even
// though BIMI is the headline trick: Gravatar is keyed to the *exact* address, so
// it never wrongly stamps a domain-wide brand logo onto an individual who happens
// to share a corporate domain. Brand / no-reply senders have no Gravatar, so BIMI
// (the DNS-published, authenticated logo) still wins exactly where it should, with
// the site favicon as the last resort before the generated initials.
//
// All fetching is server-side: the user's browser never contacts Gravatar/the
// sender's domain, so this leaks no "email opened" signal and no recipient IP —
// it stays consistent with the remote-image blocking we do for message bodies.
import dns from "node:dns/promises";
import crypto from "node:crypto";
import { env } from "../env";

export type AvatarSource = "bimi" | "gravatar" | "libravatar" | "brandfetch" | "favicon";

export interface ResolvedAvatar {
  source: AvatarSource;
  contentType: string;
  data: Buffer;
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

/** GET an image URL, bounded by a timeout and a size cap. null on any failure. */
async function fetchImage(
  url: string,
  accept: string,
): Promise<{ contentType: string; data: Buffer } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { Accept: accept, "User-Agent": UA },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!contentType.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return null;
    return { contentType, data: buf };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** BIMI: a domain publishes an authenticated brand logo (SVG) via DNS TXT. */
async function resolveBimi(domain: string): Promise<ResolvedAvatar | null> {
  const records = await withTimeout(dns.resolveTxt(`default._bimi.${domain}`), FETCH_TIMEOUT_MS);
  if (!records) return null;
  // Each record is split into chunks; join chunks, then join multiple records.
  const txt = records.map((chunks) => chunks.join("")).join(" ");
  const m = txt.match(/(?:^|[;\s])l\s*=\s*([^;\s]+)/i);
  if (!m) return null;
  const url = m[1].trim();
  if (!/^https:\/\//i.test(url)) return null;
  const img = await fetchImage(url, "image/svg+xml,image/*");
  // BIMI logos are SVG Tiny P/S; only accept SVG so we don't serve junk.
  if (!img || !/svg/i.test(img.contentType)) return null;
  return { source: "bimi", contentType: "image/svg+xml", data: img.data };
}

/** Gravatar: a personal photo keyed to the address. d=404 lets us fall through. */
async function resolveGravatar(email: string): Promise<ResolvedAvatar | null> {
  const hash = crypto.createHash("md5").update(email).digest("hex");
  const img = await fetchImage(`https://www.gravatar.com/avatar/${hash}?s=256&d=404`, "image/*");
  return img ? { source: "gravatar", contentType: img.contentType, data: img.data } : null;
}

/** Libravatar: Gravatar-compatible and email-keyed, but a superset (its own DB
 *  plus a Gravatar fallback) — catches people who registered only there. */
async function resolveLibravatar(email: string): Promise<ResolvedAvatar | null> {
  const hash = crypto.createHash("sha256").update(email).digest("hex");
  const img = await fetchImage(
    `https://seccdn.libravatar.org/avatar/${hash}?s=256&d=404`,
    "image/*",
  );
  return img ? { source: "libravatar", contentType: img.contentType, data: img.data } : null;
}

/** Brandfetch, high-res fresh brand logos by domain. Two backends; whichever is
 *  configured (Logo API client ID preferred, else Brand API key). */
async function resolveBrandfetch(domain: string): Promise<ResolvedAvatar | null> {
  if (env.brandfetchClientId) return resolveBrandfetchCdn(domain, env.brandfetchClientId);
  if (env.brandfetchApiKey) return resolveBrandfetchApi(domain, env.brandfetchApiKey);
  return null;
}

/** Logo API: a direct image CDN. fallback/404 makes a domain with no brand return
 *  404 so we chain on (without it, it serves a lettermark placeholder). We ask for
 *  the square *icon*, not the wide logo wordmark which looks bad in a circle.
 *  (URL form, 404 behaviour and our User-Agent were all verified live.) */
async function resolveBrandfetchCdn(domain: string, id: string): Promise<ResolvedAvatar | null> {
  const img = await fetchImage(
    `https://cdn.brandfetch.io/domain/${encodeURIComponent(domain)}/fallback/404/icon?c=${encodeURIComponent(id)}`,
    "image/*",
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
async function resolveBrandfetchApi(domain: string, key: string): Promise<ResolvedAvatar | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let logos: BrandLogo[] | undefined;
  try {
    const res = await fetch(`https://api.brandfetch.io/v2/brands/${encodeURIComponent(domain)}`, {
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": UA },
    });
    if (!res.ok) return null; // 404 "Invalid Domain Name" for unknown domains
    logos = ((await res.json()) as { logos?: BrandLogo[] }).logos;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  const src = pickBrandIcon(logos);
  if (!src) return null;
  const img = await fetchImage(src, "image/*");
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
async function resolveFavicon(domain: string): Promise<ResolvedAvatar | null> {
  const img = await fetchImage(`https://icons.duckduckgo.com/ip3/${domain}.ico`, "image/*");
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

/**
 * Best photo for an address, or null if none of the sources have one. The caller
 * caches the result (including the null, as a negative) so we probe the network
 * at most once per address per TTL window.
 */
export async function resolveAvatar(email: string): Promise<ResolvedAvatar | null> {
  const addr = email.trim().toLowerCase();
  if (!addr) return null;
  const at = addr.lastIndexOf("@");
  const domain = at >= 0 ? addr.slice(at + 1) : "";

  // Personal, address-keyed sources first — safe even on shared webmail domains.
  const gravatar = await resolveGravatar(addr);
  if (gravatar) return gravatar;
  const libravatar = await resolveLibravatar(addr);
  if (libravatar) return libravatar;

  // Domain-level identity (brand logo / favicon) only means anything when the
  // domain *is* the sender. Skip it for shared webmail providers, where it would
  // brand a person with their mailbox host's logo (the "G on my friends" bug).
  if (!domain.includes(".") || FREEMAIL.has(domain)) return null;

  const bimi = await resolveBimi(domain); // crisp authenticated vector logo
  if (bimi) return bimi;
  const brand = await resolveBrandfetch(domain); // high-res raster logo
  if (brand) return brand;
  return await resolveFavicon(domain); // last-resort site icon
}
