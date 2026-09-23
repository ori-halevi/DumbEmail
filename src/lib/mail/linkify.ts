// Find the URLs inside a PLAIN-TEXT mail body.
//
// Rich mail arrives as real markup — sanitizeEmailHtml rewrites every <a> with
// target="_blank" rel="noopener noreferrer nofollow" — but a text/plain body is just
// characters, so a link in it is dead unless we find it ourselves. This is the pure
// matcher; <LinkedText> renders what it returns as anchors.
//
// DELIBERATELY CONSERVATIVE: an explicit http(s) scheme, or a leading "www." — and
// nothing else. Linkifying bare "something.co" runs would also swallow "index.js",
// "v1.2.3" and every filename in a technical mail, and a link that goes somewhere
// wrong is worse than text that stays text.
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

const BRACKETS: [string, string][] = [
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
];

function occurrences(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

// A URL that ends a sentence swallows the punctuation ("…see https://x.co/a.") — so
// trim what can't belong to it: trailing sentence marks, and a closing bracket the
// URL never opened (the Wikipedia case "https://x.co/a_(b)" keeps its own pair).
function trimTrailing(url: string): string {
  let u = url;
  for (;;) {
    const before = u;
    u = u.replace(/[.,;:!?׳״'"“”‘’«»]+$/u, "");
    for (const [open, close] of BRACKETS) {
      while (u.endsWith(close) && occurrences(u, close) > occurrences(u, open)) {
        u = u.slice(0, -1);
      }
    }
    if (u === before) return u;
  }
}

// "www.x.co" is a link people expect to work; give it the scheme the browser needs.
function absolute(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** One URL found in a body: where it sits, the text to show, and where it goes. */
export interface FoundLink {
  /** Index of the first character of `text` within the source string. */
  start: number;
  /** Index just past its last character. */
  end: number;
  /** The URL exactly as written (what the reader sees). */
  text: string;
  /** The absolute href to open (a scheme added for a bare "www." link). */
  href: string;
}

/** Every URL in a plain-text body, in order. */
export function findLinks(text: string): FoundLink[] {
  const links: FoundLink[] = [];
  URL_RE.lastIndex = 0;
  for (let m = URL_RE.exec(text); m; m = URL_RE.exec(text)) {
    const url = trimTrailing(m[0]);
    if (!url) {
      // Nothing left after trimming (a lone "www." say) — keep scanning past it.
      URL_RE.lastIndex = m.index + m[0].length;
      continue;
    }
    links.push({ start: m.index, end: m.index + url.length, text: url, href: absolute(url) });
    URL_RE.lastIndex = m.index + url.length;
  }
  return links;
}

/** The first shareable URL in a text — the link the chat unfurls into a preview
 *  card. Shares findLinks' matcher, so the card and the tappable text in the bubble
 *  can never disagree about where a URL ends. */
export function firstUrl(text: string | null): string | null {
  if (!text) return null;
  return findLinks(text)[0]?.href ?? null;
}

// An HTML entity that closes a URL typed into rich text. The composer escapes what
// the user typed, so "<https://x.co>" arrives as "&lt;https://x.co&gt;" — and the
// raw matcher would otherwise run the link on through the "&gt;".
const URL_STOP_ENTITY = /&(?:lt|gt|quot|apos|nbsp|#0*(?:34|39|60|62|160)|#x0*(?:22|27|3c|3e|a0));/i;

// Tags whose text is never linkified: an existing link (don't nest anchors), and
// blocks that aren't prose at all.
const SKIP_TAGS = new Set(["a", "style", "script", "title", "textarea", "button", "code", "pre"]);

/**
 * Make the bare URLs inside an HTML body clickable — the rich-text twin of
 * findLinks. A message typed in our own composer is sent as HTML (the editor's
 * markup), and a URL typed there is just text inside it: without this it renders
 * dead, while the very same text sent plain would be a link.
 *
 * Only TEXT outside an existing <a> (and outside non-prose blocks) is touched;
 * tags and attributes pass through byte for byte. Entities are left encoded, which
 * is exactly right for the href too: "?a=1&amp;b=2" in an attribute decodes back
 * to "?a=1&b=2". The anchors match what sanitizeEmailHtml emits for rich mail.
 */
export function linkifyHtml(html: string): string {
  if (!html || !/https?:\/\/|www\./i.test(html)) return html;
  let skipDepth = 0;
  // Tag or text, in document order. Comments are consumed whole as "tags".
  return html.replace(/<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|[^<]+|</g, (chunk, tag) => {
    if (tag !== undefined) {
      const name = tag.toLowerCase();
      if (SKIP_TAGS.has(name)) {
        if (chunk[1] === "/") skipDepth = Math.max(0, skipDepth - 1);
        else if (!chunk.endsWith("/>")) skipDepth++;
      }
      return chunk;
    }
    if (chunk[0] === "<" || skipDepth > 0) return chunk;
    const links = findLinks(chunk);
    if (links.length === 0) return chunk;
    let out = "";
    let last = 0;
    for (const link of links) {
      // Search one char past the link: findLinks already trimmed the entity's own
      // closing ";" as sentence punctuation, leaving a bare "&gt" behind.
      const stop = chunk.slice(link.start, link.end + 1).search(URL_STOP_ENTITY);
      const text = stop >= 0 ? trimTrailing(link.text.slice(0, stop)) : link.text;
      if (!text || /^www\.$/i.test(text)) continue;
      const end = link.start + text.length;
      out += chunk.slice(last, link.start);
      out += `<a href="${absolute(text)}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`;
      last = end;
    }
    return out + chunk.slice(last);
  });
}
