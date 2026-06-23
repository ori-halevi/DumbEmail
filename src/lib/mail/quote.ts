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
