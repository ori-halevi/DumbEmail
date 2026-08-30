"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { findLinks } from "@/lib/mail/linkify";

// Render a plain-text mail body with its URLs as real anchors — new tab, no
// referrer, no opener, exactly like the ones sanitizeEmailHtml emits for rich mail.
// The matching itself lives in lib/mail/linkify (pure, and covered by npm test).

/** A plain-text body with its links made clickable. Drop-in for `{text}` — the
 *  caller keeps its own wrapper, whitespace handling and direction. */
export function LinkedText({
  text,
  className,
  style,
}: {
  text: string;
  className?: string;
  style?: CSSProperties;
}) {
  const parts = useMemo((): ReactNode[] => {
    const links = findLinks(text);
    if (links.length === 0) return [text];
    const out: ReactNode[] = [];
    let last = 0;
    links.forEach((link, i) => {
      if (link.start > last) out.push(text.slice(last, link.start));
      out.push(
        <a
          key={i}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          // A URL is an LTR run: inside a Hebrew line the bidi algorithm would
          // otherwise reorder its punctuation. `dir` isolates it (UA stylesheet:
          // unicode-bidi: isolate), so it reads correctly in either language.
          dir="ltr"
          // Colour is INHERITED on purpose. The bubble palette shifts per theme and
          // per side (--bubble-out / --bubble-in), and an accent-coloured link lands
          // invisibly on some of them (cupcake's teal accent on its teal bubble).
          // The underline carries the affordance; the text stays legible everywhere.
          style={{ textDecoration: "underline", textUnderlineOffset: 2, overflowWrap: "anywhere" }}
        >
          {link.text}
        </a>,
      );
      last = link.end;
    });
    if (last < text.length) out.push(text.slice(last));
    return out;
  }, [text]);
  if (!className && !style) return <>{parts}</>;
  return (
    <span className={className} style={style}>
      {parts}
    </span>
  );
}
