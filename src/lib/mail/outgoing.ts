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
