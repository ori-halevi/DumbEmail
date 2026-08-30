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
