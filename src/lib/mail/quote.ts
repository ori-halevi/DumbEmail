// Trim the "joined-on" quoted history from a message body so a chat bubble
// shows only what's genuinely new — the way Gmail collapses a reply behind a
// "•••". We split rather than discard: the visible part is shown, the quoted
// part is offered behind a toggle.
//
// Plain text and HTML need different detection (markers survive in raw HTML but
// are gone after sanitization), so each has its own splitter. Both are
// heuristic — email has no reliable "new content ends here" marker — and tuned
// to be conservative: when unsure, keep everything visible.

export interface Split {
  visible: string;
  quoted: string;
}

// ── Plain text ──────────────────────────────────────────────────────────────

// Attribution / divider lines that begin a quoted reply or forward. Matched
// against a trimmed line. Covers Gmail/Outlook/Apple in English and Hebrew.
const ATTRIBUTION = [
  /^on\b.+\bwrote:?\s*$/i, // "On <date>, <name> wrote:"
  /^.{0,120}\bwrote:\s*$/i, // generic "<name> wrote:"
  /^בתאריך\b.*כתב/, // Gmail Hebrew "בתאריך … כתב/ה:"
  /^.{0,120}כתב(?:\/ה)?\s*:?\s*$/, // generic Hebrew "<name> כתב/ה:"
  /^-{2,}\s*(?:original message|forwarded message|הודעה מקורית|הודעה שהועברה)\s*-{2,}/i,
  /^_{5,}\s*$/, // Outlook underscore divider
  /^-{5,}\s*$/, // generic divider rule
];

const HEADER_START = /^(?:from|מאת):\s*\S/i;
const HEADER_FOLLOW = /^(?:sent|to|cc|subject|date|reply-to|נשלח|אל|עותק|נושא|תאריך):/i;

function isHeaderBlock(lines: string[], i: number): boolean {
  // Only treat a "From:" line as the start of a quote when an Outlook-style
  // header block follows it — otherwise a sentence beginning "From..." trips it.
  for (let j = i + 1; j <= i + 4 && j < lines.length; j++) {
    if (HEADER_FOLLOW.test(lines[j].trim())) return true;
  }
  return false;
}

function isBoundary(line: string, lines: string[], i: number): boolean {
  if (!line) return false;
  if (line.startsWith(">")) return true; // a quoted line
  if (line === "--") return true; // signature delimiter ("-- ")
  if (HEADER_START.test(line) && isHeaderBlock(lines, i)) return true;
  return ATTRIBUTION.some((re) => re.test(line));
}

/** Split plain text into its new content and the trailing quote/signature. */
export function splitQuotedText(text: string): Split {
  if (!text) return { visible: "", quoted: "" };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let cut = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isBoundary(lines[i].trim(), lines, i)) {
      cut = i;
      break;
    }
  }
  if (cut < 0) return { visible: text.replace(/\s+$/, ""), quoted: "" };

  const visible = lines.slice(0, cut).join("\n").replace(/\s+$/, "");
  const quoted = lines.slice(cut).join("\n").trim();
  // A reply with nothing above the quote (e.g. a bare forward) — keep it all
  // visible rather than collapsing the whole message.
  if (!visible.trim()) return { visible: text.replace(/\s+$/, ""), quoted: "" };
  return { visible, quoted };
}

// ── Quote preview ───────────────────────────────────────────────────────────
//
// A compact, boilerplate-free glimpse of what a quoted/forwarded block actually
// *says* — so the chat can hint "there may be real content in here" (the meat is
// often buried under a forward's From/Date/Subject/To headers) and let you read
// the gist without opening the whole thing. Operates on the plain-text
// projection of the quote: it classifies the block, recovers the original
// author and (for forwards) the subject, then pulls the first line or two of
// genuine content. Returns null when the quote is just a signature or carries no
// readable content — the caller then keeps the unobtrusive toggle instead.

export interface QuotePreview {
  kind: "forward" | "reply" | "quote";
  author: string | null; // the original sender's display name, if detected
  subject: string | null; // a forwarded message's subject, if present
  text: string; // a short, clean snippet of the actual quoted content
}

const FWD_DIVIDER = /forwarded message|הודעה שהועברה/i;
const FROM_PREVIEW = /^(?:from|מאת):\s*(.+)$/i;
const SUBJECT_PREVIEW = /^(?:subject|נושא):\s*(.+)$/i;
// The start of an Outlook/Gmail header block — drags the rest of the block with it.
const HEADER_START_PREVIEW = /^(?:from|מאת):\s*\S/i;
// Any header line, skipped wholesale while inside a forward's header block.
const HEADER_ANY = /^(?:from|sent|to|cc|bcc|subject|date|reply-to|מאת|נשלח|אל|עותק|נושא|תאריך|עבור):/i;
// Invisible Unicode bidi controls (LRM/RLM, the LRE…RLO embeds/overrides, and
// the isolates) that mail clients sprinkle around RTL header lines. They'd
// defeat a leading "^From:" / "^Date:" match — and then those header lines leak
// into the snippet — so we strip them off every line before parsing.
const BIDI = /[‎‏‪-‮⁦-⁩]/g;

// Pull a human name from an address-ish string: prefer the display name before
// "<email>", strip wrapping quotes; fall back to the bare address.
function nameFromAddress(s: string): string | null {
  const v = s.trim();
  if (!v) return null;
  const lt = v.indexOf("<");
  const name = (lt > 0 ? v.slice(0, lt) : v).trim().replace(/^["']|["']$/g, "");
  return name || null;
}

// "On <date>, <Name> wrote:" / "בתאריך <date>, <Name> כתב/ה:" → the name. Dates
// carry their own commas, so we take the last comma-separated segment before the
// verb — best-effort, since these formats vary wildly across clients/locales.
function nameFromAttribution(line: string): string | null {
  let m = /^on\b.*,\s*([^,]+?)\s+wrote:?\s*$/i.exec(line);
  if (m) return nameFromAddress(m[1]);
  m = /^בתאריך\b.*,\s*([^,]+?)\s+כתב/.exec(line);
  if (m) return nameFromAddress(m[1]);
  return null;
}

/**
 * Distil a quoted/forwarded block into a short, clean preview, or null when
 * there's nothing worth previewing (a bare signature, no readable body). The
 * snippet is the genuine content only — a forward's From/Date/To headers are
 * recovered separately (author/subject) or left for the expanded view, never
 * shown in the gist.
 */
export function previewQuote(quoted: string): QuotePreview | null {
  if (!quoted) return null;
  const lines = quoted
    .replace(/\r\n?/g, "\n")
    .split("\n")
    // Strip bidi marks, then leading "> " markers, so headers and nested replies
    // both normalise to plain, left-anchored text.
    .map((l) => l.replace(BIDI, "").replace(/^\s*(?:>\s?)+/, "").trim());

  let kind: QuotePreview["kind"] | null = null;
  let author: string | null = null;
  let subject: string | null = null;
  // Inside a header block we skip every line until the blank line that ends it —
  // so wrapped recipients or labels we don't recognise can't leak into the gist.
  let inHeaderBlock = false;
  let start = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) {
      if (inHeaderBlock) {
        start = i + 1; // the blank line closes the header block; the body follows
        break;
      }
      continue;
    }
    if (FWD_DIVIDER.test(line)) {
      kind = "forward";
      inHeaderBlock = true;
      continue;
    }
    if (ATTRIBUTION.some((re) => re.test(line))) {
      if (kind == null) kind = "reply";
      author = author ?? nameFromAttribution(line);
      continue;
    }
    if (HEADER_START_PREVIEW.test(line)) {
      inHeaderBlock = true;
      author = author ?? nameFromAddress(FROM_PREVIEW.exec(line)?.[1] ?? "");
      continue;
    }
    if (HEADER_ANY.test(line)) {
      subject = subject ?? (SUBJECT_PREVIEW.exec(line)?.[1]?.trim() || null);
      continue;
    }
    if (inHeaderBlock) continue; // a wrapped recipient / unknown header line
    // The first genuine body line (e.g. a reply with no header block at all).
    start = i;
    break;
  }

  // Collect the first paragraph of real content.
  const content: string[] = [];
  for (let i = start; i >= 0 && i < lines.length; i++) {
    const line = lines[i];
    if (!line) {
      if (content.length) break;
      continue;
    }
    if (line === "--") break; // a signature delimiter
    content.push(line);
    if (content.join(" ").length > 140) break;
  }

  let text = content.join(" ").replace(/\s+/g, " ").trim();
  if (text.length > 160) text = text.slice(0, 159).trimEnd() + "…";
  if (kind == null) kind = "quote";

  // Worth a card when there's real content or, failing that, a forwarded subject.
  if (!text && !subject) return null;
  return { kind, author, subject, text };
}

// ── Quote chain ─────────────────────────────────────────────────────────────
//
// A reply quote is RECURSIVE: each reply quotes the message it answered, which
// already carried ITS quote, and so on — so one quoted block often holds the whole
// history as nested ">"s. This distils that block into the individual messages it
// carries (outer / most-recent first), so the UI can show the chain as a readable
// list instead of a wall of nesting. The single-glimpse sibling is previewQuote.

export interface QuoteMessage {
  author: string | null; // the sender of this quoted message, if parsed
  subject: string | null; // a forwarded message's subject, if present
  text: string; // the clean body of this quoted message
}

const MAX_CHAIN = 40; // guard against pathological deep nesting

/** Split an accumulated (recursive) quote into its individual messages, newest first.
 *  Each attribution / forward-divider opens a new message; ">" nesting and header
 *  blocks are flattened away, and each message keeps only its genuine body. Operates
 *  on the plain-text projection of the quote. */
export function parseQuoteChain(quoted: string): QuoteMessage[] {
  if (!quoted) return [];
  const lines = quoted
    .replace(/\r\n?/g, "\n")
    .split("\n")
    // Strip bidi marks and any depth of leading "> " so every nesting level
    // normalises to plain, left-anchored text.
    .map((l) => l.replace(BIDI, "").replace(/^\s*(?:>\s?)+/, "").replace(/\s+$/, ""));

  const out: QuoteMessage[] = [];
  let cur: QuoteMessage | null = null;
  let inHeaderBlock = false;

  const flush = () => {
    if (!cur) return;
    cur.text = cur.text.replace(/\n{3,}/g, "\n\n").trim();
    if (cur.text || cur.author || cur.subject) out.push(cur);
    cur = null;
  };
  const open = (author: string | null) => {
    flush();
    cur = { author, subject: null, text: "" };
  };

  for (const line of lines) {
    if (out.length >= MAX_CHAIN) break;
    const trimmed = line.trim();
    if (FWD_DIVIDER.test(line)) {
      open(null);
      inHeaderBlock = true;
      continue;
    }
    if (ATTRIBUTION.some((re) => re.test(trimmed))) {
      open(nameFromAttribution(trimmed));
      inHeaderBlock = false;
      continue;
    }
    if (HEADER_START_PREVIEW.test(line)) {
      inHeaderBlock = true;
      if (!cur) cur = { author: null, subject: null, text: "" };
      cur.author = cur.author ?? nameFromAddress(FROM_PREVIEW.exec(line)?.[1] ?? "");
      continue;
    }
    if (inHeaderBlock) {
      // Inside a forward's header block: capture the subject, skip the rest, and let a
      // blank line close the block so the body that follows is kept.
      if (!trimmed) inHeaderBlock = false;
      else if (cur && HEADER_ANY.test(line))
        cur.subject = cur.subject ?? (SUBJECT_PREVIEW.exec(line)?.[1]?.trim() || null);
      continue;
    }
    if (trimmed === "--") break; // a signature delimiter ends the meaningful chain
    if (!cur) cur = { author: null, subject: null, text: "" };
    cur.text += (cur.text ? "\n" : "") + line;
  }
  flush();
  return out;
}

// ── HTML ──────────────────────────────────────────────────────────────────

// Element openings that mark the start of a quoted block, by client. These are
// matched against RAW html (before sanitization strips the class/id/style).
const HTML_MARKERS = [
  /<blockquote\b/i, // most clients wrap the quote in a blockquote
  /<div[^>]*\bclass="[^"]*\bgmail_quote\b/i, // Gmail
  /<div[^>]*\bclass="[^"]*\bgmail_extra\b/i, // Gmail
  /<div[^>]*\bclass="[^"]*\bmoz-cite-prefix\b/i, // Thunderbird
  /<div[^>]*\bid="[^"]*\bdivRplyFwdMsg\b/i, // Outlook
  /<div[^>]*\bid="[^"]*\bappendonsend\b/i, // Outlook
  /<div[^>]*\bclass="[^"]*\bOutlookMessageHeader\b/i, // Outlook
  /<div[^>]*\bstyle="[^"]*border-top:[^"]*1\.0pt/i, // Outlook reply divider
  /<hr[^>]*\bid="[^"]*\b(?:stopSpelling|divRplyFwdMsg)\b/i, // Outlook
];

// The textual "forwarded / original message" divider as it survives *inside* the
// HTML body — even after the wrapping <blockquote>/gmail_quote was stripped on a
// round-trip (providers drop our style attrs and rewrap), or for clients that
// never used one (Outlook, Apple Mail). Splitting on this too means a forward is
// recognised regardless of which tags survive, so it always renders as a
// "ציטוט מ:" card instead of leaking its raw From/Date/Subject block into the bubble.
const HTML_FWD_DIVIDER =
  /-{2,}\s*(?:forwarded message|original message|הודעה שהועברה|הודעה מקורית)/i;

// Does this HTML carry any actual visible text (vs. just empty wrapper tags like
// `<div dir="auto">`)? Used to collapse a bare forward to an empty visible part.
function htmlHasText(html: string): boolean {
  return (
    html
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;|&#0*160;/gi, " ")
      .replace(/&[a-z0-9#]+;/gi, "")
      .trim().length > 0
  );
}

/** Split raw HTML at the first quoted-reply marker. */
export function splitQuotedHtml(html: string): Split {
  if (!html) return { visible: "", quoted: "" };
  let cut = -1;
  for (const re of HTML_MARKERS) {
    const m = re.exec(html);
    if (m && (cut < 0 || m.index < cut)) cut = m.index;
  }
  // The textual forward divider, wherever it sits — back up to the start of its
  // enclosing tag so the cut lands on a clean boundary (and any note typed above
  // the forward stays in the visible part).
  const dm = HTML_FWD_DIVIDER.exec(html);
  if (dm) {
    const back = html.lastIndexOf("<", dm.index);
    const idx = back >= 0 ? back : dm.index;
    if (cut < 0 || idx < cut) cut = idx;
  }
  // No marker at all → keep everything visible.
  if (cut < 0) return { visible: html, quoted: "" };
  // A quote that starts at the very top, with nothing above it. A *forward*
  // should still split out so it earns a "quoted from" card; a bare reply
  // history we keep fully visible (collapsing it would leave an empty bubble).
  if (cut === 0) {
    return FWD_DIVIDER.test(html)
      ? { visible: "", quoted: html }
      : { visible: html, quoted: "" };
  }
  const visible = trimTrailingHtml(html.slice(0, cut));
  const quoted = html.slice(cut);
  // A forward with nothing meaningful above it (just an empty wrapper) — drop the
  // visible part so the forwarded content shows only inside its card, never as a
  // stray empty bubble.
  if (FWD_DIVIDER.test(quoted) && !htmlHasText(visible)) {
    return { visible: "", quoted };
  }
  return { visible, quoted };
}

// Strip the trailing whitespace, <br>s and empty block tags that mail clients
// leave between the new content and the quote — otherwise the visible bubble
// ends with a big blank gap before the "show quote" toggle.
function trimTrailingHtml(html: string): string {
  let prev;
  let out = html;
  do {
    prev = out;
    out = out
      .replace(/\s+$/, "")
      .replace(/(?:<br\s*\/?>)+$/i, "")
      .replace(/&nbsp;$/i, "")
      .replace(/<(div|p)\b[^>]*>\s*(?:&nbsp;|<br\s*\/?>)?\s*<\/\1>$/i, "");
  } while (out !== prev);
  return out;
}

// ── Composing outgoing rich text ────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Build a simple, safe HTML body from typed plain text: escape it, turn URLs
 * into links, and keep line breaks — so outgoing mail is proper multipart with
 * a clickable HTML part instead of text-only.
 */
export function textToHtml(text: string): string {
  const body = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      escapeHtml(line).replace(/(https?:\/\/[^\s<]+)/g, (url) => {
        const trail = url.match(/[.,;:!?)\]]+$/)?.[0] ?? "";
        const clean = url.slice(0, url.length - trail.length);
        return `<a href="${clean}">${clean}</a>${trail}`;
      }),
    )
    .join("<br>");
  return `<div dir="auto">${body}</div>`;
}
