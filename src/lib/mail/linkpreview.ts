// Server-side link unfurling: fetch a URL's Open Graph / meta tags so a shared
// link renders as a card. Guards against SSRF (no private hosts, redirect hops
// re-validated — see lib/security/ssrf), caps body size and time, and caches
// results in memory.
import { isPrivateHostname, safeFetch } from "../security/ssrf";

export interface LinkPreview {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

const cache = new Map<string, { value: LinkPreview | null; at: number }>();
const TTL = 1000 * 60 * 60 * 24; // 24h
const MAX_BYTES = 300_000;
const TIMEOUT_MS = 5000;

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ");
}

// Build a property/name → content map from the document's <meta> tags (order of
// attributes varies between sites, so match each attribute independently).
function parseMetas(html: string): { props: Map<string, string>; title: string | null } {
  const props = new Map<string, string>();
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0];
    const key = /(?:property|name)=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const content = /content=["']([^"']*)["']/i.exec(tag)?.[1];
    if (key && content != null && !props.has(key)) props.set(key, decodeEntities(content.trim()));
  }
  const rawTitle = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();
  return { props, title: rawTitle ? decodeEntities(rawTitle) : null };
}

function extractPreview(html: string, baseUrl: string): LinkPreview {
  const { props, title } = parseMetas(html.slice(0, 200_000));
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const v = props.get(k);
      if (v) return v;
    }
    return null;
  };
  let image = get("og:image", "og:image:url", "og:image:secure_url", "twitter:image");
  if (image) {
    try {
      image = new URL(image, baseUrl).toString();
    } catch {
      image = null;
    }
  }
  return {
    url: baseUrl,
    title: get("og:title", "twitter:title") ?? title,
    description: get("og:description", "twitter:description", "description"),
    image,
    siteName: get("og:site_name"),
  };
}

async function readLimited(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return res.text();
  const decoder = new TextDecoder();
  let out = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // Cap on the chunk BEFORE buffering it: a hostile server can send the whole
    // body as one giant chunk, which the old "decode then check" order would
    // buffer in full before the size check ever fired. Decode only up to the
    // remaining budget, then stop.
    if (total + value.byteLength >= max) {
      out += decoder.decode(value.subarray(0, max - total));
      await reader.cancel().catch(() => {});
      break;
    }
    total += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreview | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (isPrivateHostname(url.hostname)) return null; // quick reject before cache/DNS

  const key = url.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;

  let preview: LinkPreview | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // safeFetch resolves DNS + re-checks each redirect hop against private ranges.
    const res = await safeFetch(key, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; DumbEmail/1.0; +link-preview)",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) {
      // Read the body UNDER the same abort timer: a server that sends headers fast
      // then dribbles the body one byte at a time would otherwise hang here forever
      // (the size cap only fires once MAX_BYTES arrives, which never happens).
      const result = extractPreview(await readLimited(res, MAX_BYTES), key);
      // Only worth a card if it has at least a title or image.
      if (result.title || result.image) preview = result;
    }
  } catch {
    preview = null;
  } finally {
    clearTimeout(timer);
  }
  cache.set(key, { value: preview, at: Date.now() });
  return preview;
}
