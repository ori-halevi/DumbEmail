// Cleaning the editor's own artefacts out of HTML on its way into a mail.
//
// contentEditable does not only apply what you asked for. Commands that move
// text into a new block — a list, an alignment — "preserve" the colour you
// were looking at by copying the cascade's value into a span. In this app that
// value is a CSS VARIABLE, because the theme owns the text colour, so what
// lands in the markup is `color: var(--fg)`.
//
// Mail has no theme. The recipient's client sees a declaration that resolves to
// nothing, and — worse — our own reader counts any `color:` in a body as rich
// mail and puts the message on the white paper canvas. A chat message would
// therefore move onto paper because someone made a numbered list, which is
// exactly backwards: the canvas is supposed to mean "the writer chose a design
// email can carry". A variable is not a design, it is a leak.

/**
 * Drop colour declarations whose value is a CSS variable, and any style
 * attribute left empty by that.
 *
 * Deliberately narrow: only `var(...)` goes. A real colour — the one someone
 * picked in the letter's palette — is the author's decision and travels.
 * Only double-quoted attributes are considered, which is what every engine's
 * contentEditable serializer emits.
 */
export function stripThemeColors(html: string): string {
  if (!html.includes("var(")) return html; // the common case: nothing to do
  return html.replace(/\sstyle="([^"]*)"/gi, (_whole, body: string) => {
    const kept = body
      .split(";")
      .filter((decl) => {
        const colon = decl.indexOf(":");
        if (colon < 0) return !!decl.trim();
        const prop = decl.slice(0, colon);
        const value = decl.slice(colon + 1);
        const isColour = /^\s*(?:color|background(?:-color)?)\s*$/i.test(prop);
        return !(isColour && /var\(/i.test(value));
      })
      .map((d) => d.trim())
      .filter(Boolean);
    // An emptied <span> is left where it is. It carries nothing and renders as
    // nothing, and pairing it with its own closing tag through a regex is how
    // a sanitizer grows a bug: the cost of tidiness here is higher than the
    // mess.
    return kept.length ? ` style="${kept.join(";")}"` : "";
  });
}

/**
 * A plain-text version of composed HTML, for the mail's text/plain part.
 *
 * Every mail carries both parts, and a reader on the text one is not a corner
 * case: it is what a screen reader, a watch, a notification preview and a
 * plain-text client all show. So the text part has to be the same message,
 * not the same message with the tags deleted — a list that lost its bullets
 * and a link that lost its address are both worse than no formatting at all.
 *
 * Regex rather than the DOM on purpose: this has to run where there is no
 * document (the send path on the server side of the relay, and the self-test),
 * and the input is always OUR OWN editor's markup, never a stranger's mail.
 */
export function htmlToText(html: string): string {
  let s = html;
  // A link keeps its address, unless the text already IS the address.
  s = s.replace(
    /<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, "").trim();
      const url = href.trim();
      if (!url || !text) return text || url;
      const bare = url.replace(/^mailto:/i, "");
      return text === url || text === bare ? text : `${text} (${bare})`;
    },
  );
  s = s.replace(/<\s*li\b[^>]*>/gi, "\u2022 ");
  s = s.replace(/<\s*br\s*\/?\s*>/gi, "\n");
  s = s.replace(/<\s*\/(?:p|div|li|tr|h[1-6]|blockquote|ul|ol)\s*>/gi, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = s
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d{1,6});/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    // Last, so a &amp;lt; in the source does not become a tag on the way out.
    .replace(/&amp;/gi, "&");
  return s
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Plain typed text as HTML — the inverse of htmlToText, for carrying a
 *  plain-text draft into the expanded composer without losing its lines. */
export function textToHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r/g, "")
    .replace(/\n/g, "<br>");
}

/** The author's own default styling, as the composers hold it. */
export interface ComposedStyle {
  fontFamily?: string;
  fontSizePx?: number | null;
  color?: string;
}

/**
 * The body HTML a composer actually sends: the editor's markup, cleaned of the
 * theme's own leftovers, wrapped in the author's default styling.
 *
 * One function for every composer in the app. There were two before — the
 * chat's and the "new conversation" forms' — and they had already drifted:
 * only one of them stripped the theme colours, so the same message sent from
 * the other place arrived on the paper canvas.
 */
export function composedBodyHtml(innerHtml: string, style: ComposedStyle): string {
  const h = stripThemeColors(innerHtml);
  const parts: string[] = [];
  if (style.fontFamily) parts.push(`font-family:${style.fontFamily}`);
  if (style.fontSizePx) parts.push(`font-size:${style.fontSizePx}px`);
  if (style.color) parts.push(`color:${style.color}`);
  return parts.length ? `<div style="${parts.join(";")}">${h}</div>` : h;
}
