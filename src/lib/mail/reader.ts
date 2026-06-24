// Reader-mode projection: turn our already-sanitized email HTML into a clean,
// text-first version that renders in the app's OWN theme — the Telegram-feel
// where a marketing email reads like a chat message, not a web page. We drop the
// sender's colours/backgrounds and table-layout scaffolding and keep just the
// content (text, links, lists, real inline images).
//
// The input is trusted: it has already been through sanitizeEmailHtml, so this
// is pure presentation, NOT a security boundary — it only ever removes markup.

/** Project sanitized email HTML to its clean, in-theme reader form. */
export function toReaderHtml(html: string): string {
  let h = html;
  // Drop held-back remote images — in heavy mail they're logos/hero banners/
  // tracking pixels: pure decoration once we've gone text-first. (Inline cid:/
  // data: images — real photos/attachments — keep their src and stay.)
  h = h.replace(/<img\b[^>]*\bdata-blocked-src=[^>]*>/gi, "");
  // Strip every inline style (colour/background/size); the reader re-themes.
  h = h.replace(/\sstyle="[^"]*"/gi, "");
  // Linearise table layout: each row becomes a line, each cell a soft gap, then
  // the table scaffolding tags themselves are unwrapped.
  h = h.replace(/<\/tr\s*>/gi, "<br>");
  h = h.replace(/<\/(?:td|th)\s*>/gi, " ");
  h = h.replace(
    /<\/?(?:table|thead|tbody|tfoot|tr|td|th|col|colgroup|caption)\b[^>]*>/gi,
    "",
  );
  // Tidy: collapse nbsp spacers and long <br> runs, then trim leading/trailing
  // breaks/space/nbsp left behind by the empty layout cells we just unwrapped.
  h = h.replace(/(?:&nbsp;\s*){2,}/gi, " ");
  h = h.replace(/(?:\s*<br\s*\/?>\s*){3,}/gi, "<br><br>");
  h = h.replace(/^(?:\s|<br\s*\/?>|&nbsp;)+/i, "").replace(/(?:\s|<br\s*\/?>|&nbsp;)+$/i, "");
  return h.trim();
}
