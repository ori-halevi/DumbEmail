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
// Header lines we skip wholesale while scanning past a forward's header block.
const HEADER_ANY = /^(?:from|sent|to|cc|bcc|subject|date|reply-to|מאת|נשלח|אל|עותק|נושא|תאריך|עבור):/i;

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
 * there's nothing worth previewing (a bare signature, no readable body).
 */
export function previewQuote(quoted: string): QuotePreview | null {
  if (!quoted) return null;
  const lines = quoted.replace(/\r\n?/g, "\n").split("\n");

  let kind: QuotePreview["kind"] | null = null;
  let author: string | null = null;
  let subject: string | null = null;
  const content: string[] = [];

  for (const raw of lines) {
    // Strip leading "> " markers so a nested reply reads as plain content.
    const line = raw.replace(/^\s*(?:>\s?)+/, "").trim();

    if (content.length === 0) {
      // Still in the boilerplate preamble — classify it and skip.
      if (!line) continue;
      if (isBoundary(line, lines, 0) || HEADER_ANY.test(line)) {
        if (kind == null && FWD_DIVIDER.test(line)) kind = "forward";
        else if (kind == null && ATTRIBUTION.some((re) => re.test(line))) kind = "reply";
        const nm = nameFromAttribution(line) ?? FROM_PREVIEW.exec(line)?.[1];
        if (nm && !author) author = nameFromAddress(nm);
        const sub = SUBJECT_PREVIEW.exec(line)?.[1];
        if (sub && !subject) subject = sub.trim() || null;
        if (line === "--") break; // signature — no real content follows
        continue;
      }
      // First genuine content line.
      content.push(line);
    } else {
      if (line === "--") break;
      if (!line) break; // a blank line ends the first content paragraph
      content.push(line);
      if (content.join(" ").length > 140) break;
    }
  }

  if (kind == null && /^\s*>/.test(lines.find((l) => l.trim()) ?? "")) kind = "quote";

  let text = content.join(" ").replace(/\s+/g, " ").trim();
  if (text.length > 160) text = text.slice(0, 159).trimEnd() + "…";

  if (!text) {
    // No body content recovered — a forwarded subject is still a useful hint.
    if (subject) return { kind: kind ?? "forward", author, subject, text: subject };
    return null;
  }
  return { kind: kind ?? "quote", author, subject, text };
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

/** Split raw HTML at the first quoted-reply marker. */
export function splitQuotedHtml(html: string): Split {
  if (!html) return { visible: "", quoted: "" };
  let cut = -1;
  for (const re of HTML_MARKERS) {
    const m = re.exec(html);
    if (m && (cut < 0 || m.index < cut)) cut = m.index;
  }
  // No marker, or the message *is* a quote from the very top → keep it all.
  if (cut <= 0) return { visible: html, quoted: "" };
  return { visible: html.slice(0, cut), quoted: html.slice(cut) };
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
