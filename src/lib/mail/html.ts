// Email-HTML helpers: decode entities, project to plain text, and — most
// importantly — sanitize untrusted message HTML into a safe inline subset
// before it ever reaches the browser. Anyone can mail you arbitrary markup, so
// this runs on every body we render.
//
// Strategy: a strict allowlist. We drop whole dangerous elements (script/style/
// etc. with their content), keep only a small set of formatting tags, and strip
// EVERY attribute except a vetted few (href on <a>, src/alt on <img>, and a
// sanitized text/background color on the rest) whose values are validated, then
// re-EMIT each allowed tag from scratch — so no attacker-supplied attribute (event
// handler, class, unvetted style) is ever passed through verbatim. The tokenizer
// is quote-aware so an attribute value containing ">" can't prematurely close a
// tag. This is a hosted, multi-user renderer of arbitrary inbound mail; the
// residual risk is mutation XSS on adversarially-malformed markup. If that ever
// matters, swap this for a real parser-based sanitizer (DOMPurify on linkedom).

/** Decode the common HTML entities (numeric + a handful of named ones). */
export function decodeEntities(s: string): string {
  const cp = (n: number) => {
    try {
      return String.fromCodePoint(n);
    } catch {
      return "";
    }
  };
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => cp(parseInt(d, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&(?:apos|#39);/gi, "'");
}

/** Flatten HTML to plain text (for snippets and the text fallback). */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|br|li|tr|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Does this HTML actually embed the given Content-ID inline (an
 * `<img src="cid:…">`)? A part is only truly "inline" when the body references
 * it — a leftover Content-ID on an unreferenced attachment (e.g. a forwarded
 * inline image a client re-attached) must still surface as a real attachment,
 * not be hidden as if it rendered in the body. `cid` is expected without the
 * angle brackets.
 */
export function htmlReferencesCid(
  html: string | null | undefined,
  cid: string | null | undefined,
): boolean {
  if (!html || !cid) return false;
  return html.toLowerCase().includes("cid:" + cid.toLowerCase());
}

// Formatting/structural tags we keep. Everything else has its tag dropped but
// its text content preserved (e.g. <font>, <center>).
const ALLOWED_TAGS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "code", "col", "colgroup",
  "dd", "div", "dl", "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
  "i", "img", "li", "ol", "p", "pre", "q", "s", "small", "span", "strike",
  "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr",
  "u", "ul",
]);

// Standalone tags that carry no safe payload (their text content, if any, stays).
const DANGEROUS_VOID =
  /<\/?(?:meta|link|base|object|embed|applet|iframe|frame|frameset|noscript|template|form|input|button|select|option|label|fieldset|svg|math)\b[^>]*>/gi;

function stripDangerousBlocks(html: string): string {
  return (
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      // Paired removal — drop these elements together with their content.
      .replace(
        /<(script|style|title|textarea|noscript|template|svg|math)\b[\s\S]*?<\/\1>/gi,
        "",
      )
      // A dangling, unclosed <script>/<style> (e.g. a truncated email) would
      // otherwise leak its source as visible text — drop from the tag to the end.
      .replace(/<(?:script|style)\b[\s\S]*$/gi, "")
      .replace(DANGEROUS_VOID, "")
  );
}

const ALLOWED_URL_SCHEME = /^(?:https?:|mailto:|tel:)/i;

// Strip whitespace/control characters attackers slip into URLs to dodge the
// scheme check (e.g. "java\tscript:") before we evaluate them.
function stripControl(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c > 32 && c !== 127) out += ch;
  }
  return out;
}

function getAttr(attrs: string, name: string): string | null {
  const m = attrs.match(
    new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  if (!m) return null;
  return m[2] ?? m[3] ?? m[4] ?? "";
}

function escapeAttr(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Validate a single CSS color (hex, rgb/rgba, or a named color). Rejects
// url()/expression()/anything exotic, so it's safe to echo into a style attr.
function safeColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v) || /^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/.test(v)) return v;
  if (/^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)$/.test(v)) {
    return v;
  }
  if (/^[a-z]{3,20}$/.test(v)) return v; // named color (red, teal, transparent…)
  return null;
}

// A safe font-family list (letters/digits/spaces/commas/quotes/hyphens only —
// no url()/expression()/braces), bounded in length. Quotes are legit in family
// lists ("Times New Roman") and are escaped by escapeAttr at emit time.
function safeFontFamily(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim();
  if (!v || v.length > 120) return null;
  if (!/^[a-zA-Z0-9\s,'"_-]+$/.test(v)) return null;
  return v;
}

// A safe, clamped font-size — so our own composed size survives and incoming
// mail's sizing stays sane (a stray huge value from a marketing email can't
// blow up a bubble). px/pt bounded to 8–48; em/rem/% to a small factor.
function safeFontSize(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /^(\d{1,3}(?:\.\d+)?)(px|pt|em|rem|%)$/.exec(raw.trim().toLowerCase());
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2];
  if (unit === "px" || unit === "pt") return n >= 8 && n <= 48 ? `${m[1]}${unit}` : null;
  if (unit === "%") return n >= 50 && n <= 300 ? `${m[1]}%` : null;
  return n > 0 && n <= 3 ? `${m[1]}${unit}` : null; // em/rem
}

// <font size> is the 1..7 scale from 1995, and plenty of mail systems still
// emit it — Interactive Brokers' per-message reference line is a `size="1"`
// footnote. CSS has no equivalent property, so it is mapped to the sizes
// browsers themselves use for that scale; without this the tag survives with
// its colour and loses its size, and a footnote the sender wanted whispered is
// read out at body size.
const LEGACY_FONT_PX = ["10px", "13px", "16px", "18px", "24px", "32px", "48px"];

function legacyFontSize(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  let n: number;
  // Relative forms count from 3, the default size.
  if (/^[+-][1-7]$/.test(v)) n = 3 + parseInt(v, 10);
  else if (/^[1-7]$/.test(v)) n = parseInt(v, 10);
  else return null;
  n = Math.min(7, Math.max(1, n));
  return LEGACY_FONT_PX[n - 1];
}

// Alignment is presentation, but in a letter it is also meaning: a centred
// heading, a date pushed to the far side, a right-aligned signature. Showing a
// reader plain start-aligned text is showing them something the author did not
// write — and our OWN letters are sent as text-align, so without this they
// came back from the mailbox flattened. Only the six keywords pass, so no value
// can ride in on it.
function safeAlign(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  return /^(?:left|right|center|start|end|justify)$/.test(v) ? v : null;
}

// `size` and `face` are only ever font attributes here: `size` also exists on
// <hr>, where it means a thickness in pixels, and reading it as a font size
// there would be nonsense.
const isFontTag = (tag: string) => tag.toLowerCase() === "font";

// The presentation we preserve inline: a safe text/background color plus the
// author's font family and (clamped) size — pulled from a tag's style/color/
// bgcolor and re-emitted as a minimal style="". Keeps colorful AND custom-font
// messages faithful (both incoming mail and our own composer output, whose
// font/size preference would otherwise be stripped on the round-trip).
function colorStyle(attrs: string, tag = ""): string {
  const style = getAttr(attrs, "style") ?? "";
  const fg = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)?.[1];
  const bg = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style)?.[1];
  const fam = /(?:^|;)\s*font-family\s*:\s*([^;]+)/i.exec(style)?.[1];
  const size = /(?:^|;)\s*font-size\s*:\s*([^;]+)/i.exec(style)?.[1];
  const ta = /(?:^|;)\s*text-align\s*:\s*([^;]+)/i.exec(style)?.[1];
  const legacy = isFontTag(tag);
  const color = safeColor(fg ?? getAttr(attrs, "color"));
  const background = safeColor(bg ?? getAttr(attrs, "bgcolor"));
  const family = safeFontFamily(fam ?? (legacy ? getAttr(attrs, "face") : null));
  const fontSize =
    safeFontSize(size) ?? (legacy ? legacyFontSize(getAttr(attrs, "size")) : null);
  // `align=""` is the 1995 spelling of the same thing, and mail still uses it.
  const textAlign = safeAlign(ta ?? getAttr(attrs, "align"));
  const parts: string[] = [];
  if (color) parts.push(`color:${color}`);
  if (background) parts.push(`background-color:${background}`);
  if (family) parts.push(`font-family:${family}`);
  if (fontSize) parts.push(`font-size:${fontSize}`);
  if (textAlign) parts.push(`text-align:${textAlign}`);
  // escapeAttr the assembled value (as we do for href/src/alt) so a stray quote in
  // a value can never terminate the style="" attribute early and inject markup.
  return parts.length ? ` style="${escapeAttr(parts.join(";"))}"` : "";
}

/** Allow http(s)/mailto/tel and relative links; reject javascript:, data:, etc. */
function safeUrl(raw: string | null): string | null {
  if (raw == null) return null;
  const url = stripControl(decodeEntities(raw));
  if (!url) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return ALLOWED_URL_SCHEME.test(url) ? url : null; // absolute → must be allowlisted
  }
  return url; // scheme-relative / relative
}

/** Allow remote http(s) images and inline data:image (no SVG — it can script). */
function safeImgUrl(raw: string | null): string | null {
  if (raw == null) return null;
  const url = stripControl(decodeEntities(raw));
  if (!url) return null;
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp);/i.test(url)) return url;
  if (/^https?:/i.test(url)) return url;
  return null; // drop cid: inline parts and anything exotic
}

// ── Fidelity mode ──────────────────────────────────────────────────────────
// For the inline bubble render we keep only colours (colorStyle). For the
// "show original" view — which renders in an isolated, sandboxed iframe on a
// white page — we keep a broader allowlist of *presentational* CSS so the
// designer's layout (widths, padding, fonts, alignment) survives. Values are
// still validated, so this stays XSS-safe even before the sandbox.
const FIDELITY_PROPS = new Set([
  "color", "background-color", "background",
  "text-align", "vertical-align", "text-decoration", "text-transform", "white-space",
  "font", "font-size", "font-weight", "font-style", "font-family", "line-height", "letter-spacing",
  "width", "max-width", "min-width", "height", "max-height", "min-height",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "border", "border-top", "border-right", "border-bottom", "border-left",
  "border-radius", "border-color", "border-width", "border-style",
  "border-collapse", "border-spacing", "display",
]);

// A safe CSS *value*: rejects anything that could fetch a resource, run script,
// escape the declaration, or smuggle markup. Only rgb()/rgba() function calls
// are allowed (so no url()/gradients/expression()), leaving plain colours,
// lengths, and font lists.
function safeCssValue(v: string): string | null {
  const s = v.trim();
  if (!s || s.length > 300) return null;
  const low = s.toLowerCase();
  if (/url\(|expression|javascript:|@import|[<>\\{};]|\/\*/.test(low)) return null;
  for (const fn of low.match(/[a-z-]+\s*\(/g) ?? []) {
    const name = fn.replace(/[\s(]/g, "");
    if (name !== "rgb" && name !== "rgba") return null;
  }
  if (!/^[a-zA-Z0-9\s,.#%()'"_+-]+$/.test(s)) return null;
  return s;
}

// Build a vetted style="" from a tag's inline style + legacy presentation
// attributes (align/valign/bgcolor/width/height/color), property-allowlisted.
function fidelityStyle(attrs: string, tag = ""): string {
  const decls: string[] = [];
  const seen = new Set<string>();
  const push = (prop: string, val: string | null | undefined) => {
    const p = prop.toLowerCase();
    if (!val || seen.has(p)) return;
    const safe = safeCssValue(val);
    if (safe) {
      decls.push(`${p}:${safe}`);
      seen.add(p);
    }
  };
  const style = getAttr(attrs, "style") ?? "";
  for (const part of style.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    if (FIDELITY_PROPS.has(prop)) push(prop, part.slice(idx + 1));
  }
  const align = getAttr(attrs, "align");
  if (align && /^(left|right|center|justify)$/i.test(align)) push("text-align", align);
  const valign = getAttr(attrs, "valign");
  if (valign && /^(top|middle|bottom|baseline)$/i.test(valign)) push("vertical-align", valign);
  push("background-color", safeColor(getAttr(attrs, "bgcolor")));
  push("color", safeColor(getAttr(attrs, "color")));
  if (isFontTag(tag)) {
    push("font-size", legacyFontSize(getAttr(attrs, "size")));
    push("font-family", safeFontFamily(getAttr(attrs, "face")));
  }
  for (const dim of ["width", "height"] as const) {
    const raw = (getAttr(attrs, dim) ?? "").trim();
    if (/^\d{1,5}$/.test(raw)) push(dim, `${raw}px`);
    else if (/^\d{1,5}%$/.test(raw)) push(dim, raw);
  }
  // escapeAttr the assembled value: safeCssValue permits quotes (legit in
  // font-family lists), so escape them here to guarantee a value can never break
  // out of the style="" attribute and inject a new attribute.
  return decls.length ? ` style="${escapeAttr(decls.join(";"))}"` : "";
}

// colspan/rowspan have no CSS equivalent, so keep them as (integer-validated)
// attributes on table cells in fidelity mode.
function spanAttrs(attrs: string): string {
  let out = "";
  for (const a of ["colspan", "rowspan"] as const) {
    const v = (getAttr(attrs, a) ?? "").trim();
    if (/^\d{1,3}$/.test(v)) out += ` ${a}="${v}"`;
  }
  return out;
}

export interface SanitizeOptions {
  // Resolve a message's cid: inline image to a servable URL; return null to drop.
  resolveCid?: (cid: string) => string | null;
  // Hold back remote (third-party) images so tracking pixels don't auto-load;
  // the client can reveal them on demand. cid:/data: images are never remote.
  //
  // This stays ON for every serialize, and that is deliberate even though the
  // `loadRemoteImages` PREFERENCE now defaults to on (2026-07-31). The server
  // never decides to fetch from a sender on the user's behalf: it ships the URL
  // held back in `data-blocked-src`, and the BROWSER swaps it into `src` when the
  // reader's own preference says so (HtmlBody). So the request — and the "I read
  // it, at this time, from this IP" signal it hands the sender, the same class of
  // signal as an MDN read receipt — only ever leaves the user's own device, on
  // their own setting, and stays reversible per message.
  blockRemoteImages?: boolean;
  // Keep the broader presentational-CSS allowlist (FIDELITY_PROPS) for an
  // isolated/sandboxed "show original" render. Off → colours only.
  fidelity?: boolean;
}

/** Resolve an <img src>: cid: parts via the caller, otherwise the URL allowlist. */
function imgSrc(
  raw: string | null,
  opts: SanitizeOptions,
): { src: string; remote: boolean } | null {
  if (raw == null) return null;
  const v = stripControl(decodeEntities(raw));
  const cid = v.match(/^cid:(.+)$/i);
  if (cid) {
    const url = opts.resolveCid ? opts.resolveCid(cid[1].replace(/[<>]/g, "")) : null;
    return url ? { src: url, remote: false } : null; // our own endpoint — not tracking
  }
  const safe = safeImgUrl(raw);
  if (!safe) return null;
  return { src: safe, remote: /^https?:/i.test(safe) }; // data:image is local
}

function cleanInvisibleNoise(html: string): string {
  // Marketing mail pads the top of the body with a "preheader": long runs of
  // zero-width characters and &nbsp; that fatten the inbox-preview line but show
  // as an ugly blob of whitespace in the open message. We build the patterns
  // from code points so this source stays free of literal invisible characters.
  const esc = (c: number) => "\\u" + c.toString(16).padStart(4, "0");
  // CGJ, zero-width space, word joiner, BOM, soft hyphen — never meaningful in
  // body text. We keep U+200D (emoji ZWJ) and the bidi marks, which carry
  // meaning, and only collapse ZWNJ (U+200C) when it appears in runs.
  const INVIS = [0x034f, 0x200b, 0x2060, 0xfeff, 0x00ad].map(esc).join("");
  const NBSP = "(?:&nbsp;|&#0*160;|&#x0*a0;|" + esc(0x00a0) + ")";
  return html
    .replace(new RegExp("[" + INVIS + "]+", "g"), "")
    .replace(new RegExp(esc(0x200c) + "{2,}", "g"), "")
    .replace(new RegExp(NBSP + "(?:\\s|" + NBSP + "){2,}", "gi"), " ");
}

/**
 * Sanitize email HTML into a safe inline subset. Output is suitable for
 * `dangerouslySetInnerHTML` inside a `.email-html` container.
 */
export function sanitizeEmailHtml(html: string, opts: SanitizeOptions = {}): string {
  if (!html) return "";
  // Quote-aware tag matcher: the attribute run consumes whole "…"/'…' segments
  // (which may legally contain ">") so the tag closes at the REAL ">", not at a
  // ">" sitting inside an attribute value. Falls back to [^>] for unquoted chars.
  const out = stripDangerousBlocks(html).replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^>])*)>/g,
    (_full, slash, rawName, attrs) => {
      const name = rawName.toLowerCase();
      if (!ALLOWED_TAGS.has(name)) return ""; // drop tag, keep inner text
      if (slash === "/") return `</${name}>`;
      if (name === "a") {
        const href = safeUrl(getAttr(attrs, "href"));
        // In fidelity mode keep the link's own presentation — "bulletproof" email
        // CTAs are an <a> styled as a button (background/padding/border-radius); the
        // colours-only render dropped all of it and left plain underlined text.
        const styleAttr = opts.fidelity ? fidelityStyle(attrs) : "";
        return href
          ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer nofollow"${styleAttr}>`
          : `<a${styleAttr}>`;
      }
      if (name === "img") {
        const r = imgSrc(getAttr(attrs, "src"), opts);
        if (!r) return ""; // can't show safely (unresolved cid:) → drop
        const alt = getAttr(attrs, "alt");
        const altAttr = alt ? ` alt="${escapeAttr(alt)}"` : "";
        // In fidelity mode keep the image's own sizing so layout holds together.
        const styleAttr = opts.fidelity ? fidelityStyle(attrs) : "";
        // A remote image we're holding back: stash the URL so the client can
        // load it on demand, and emit no src so nothing fetches yet.
        if (r.remote && opts.blockRemoteImages) {
          return `<img data-blocked-src="${escapeAttr(r.src)}"${altAttr}${styleAttr} class="blocked-img">`;
        }
        return `<img src="${escapeAttr(r.src)}"${altAttr}${styleAttr} loading="lazy" referrerpolicy="no-referrer">`;
      }
      // Every other allowed tag — emitted with a safe style (colours only inline,
      // or the broader presentational set in fidelity mode) and table spans.
      const style = opts.fidelity ? fidelityStyle(attrs, name) : colorStyle(attrs, name);
      const extra = opts.fidelity && (name === "td" || name === "th") ? spanAttrs(attrs) : "";
      return `<${name}${style}${extra}>`;
    },
  );
  return cleanInvisibleNoise(out).trim();
}
