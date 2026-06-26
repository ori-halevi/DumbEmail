// Charset-safe wrapper around mailparser's simpleParser.
//
// mailparser decodes each part using the charset in its Content-Type header via
// iconv-lite, and silently falls back to UTF-8 whenever iconv can't honor that
// charset. Two real-world cases trigger that fallback for Hebrew mail and turn
// every letter into a U+FFFD replacement char ("פונה יקר" → "���� ���"):
//
//   1. An UNSUPPORTED-but-valid charset label. e.g. `iso-8859-8-i` — the `-i`
//      ("implicit" bidi ordering) and `-e` ("explicit") suffixes are legal email
//      charset labels but iconv-lite only knows the plain `iso-8859-8`. The
//      suffix is a bidi hint with NO effect on the byte encoding, so stripping
//      it is a lossless, deterministic fix. (This is what dan.co.il sends.)
//   2. A MISSING charset on an 8-bit body — the part is really windows-1255 but
//      declares nothing, so mailparser defaults to UTF-8. Here we detect the
//      charset from the raw bytes (jschardet) and inject it.
//
// Strategy: cheaply remap any unsupported declared charset, parse, and only if
// the result still looks broken do we run detection. Well-formed mail hits the
// fast path and pays no extra cost.
import { simpleParser, type ParsedMail } from "mailparser";
import iconv from "iconv-lite";
import jschardet from "jschardet";

const REPLACEMENT_CHAR = "�";

function hasMojibake(s: unknown): boolean {
  return typeof s === "string" && s.includes(REPLACEMENT_CHAR);
}

function parsedLooksBroken(parsed: ParsedMail): boolean {
  return (
    hasMojibake(parsed.text) ||
    hasMojibake(parsed.subject) ||
    (typeof parsed.html === "string" && hasMojibake(parsed.html))
  );
}

function isUtf8OrAscii(cs: string): boolean {
  return /^(utf-?8|us-?ascii|ascii)$/i.test(cs.trim());
}

// Rewrite the charset on every `Content-Type: text/...` header. mapFn receives
// the current charset label (or null when the header declares none) and returns
// a replacement label, or null to leave that part untouched. Returns a patched
// Buffer, or null if nothing changed. Operates on a latin1 view so the raw 8-bit
// body bytes round-trip intact (headers are ASCII).
function rewriteTextCharsets(
  source: Buffer,
  mapFn: (current: string | null) => string | null,
): Buffer | null {
  const bin = source.toString("latin1");
  let changed = false;
  // Match a WHOLE Content-Type header, including RFC 5322 folded continuation
  // lines (a line that begins with space/tab continues the header). Real mail
  // routinely puts the charset on the folded line:
  //   Content-Type: text/plain;\r\n\tcharset="iso-8859-8-i"
  // so a single-line regex would never see it.
  const headerRe = /Content-Type:[ \t]*text\/[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/gi;
  const out = bin.replace(headerRe, (block) => {
    const m = /charset\s*=\s*"?([^"\r\n;]+)"?/i.exec(block);
    if (m) {
      const repl = mapFn(m[1]);
      if (repl && repl.toLowerCase() !== m[1].trim().toLowerCase()) {
        changed = true;
        return block.replace(m[0], `charset=${repl}`);
      }
      return block;
    }
    const repl = mapFn(null);
    if (repl) {
      changed = true;
      return `${block}; charset=${repl}`;
    }
    return block;
  });
  return changed ? Buffer.from(out, "latin1") : null;
}

// Case 1: a declared charset iconv can't honor. Strip a trailing bidi suffix
// (-i / -e) if that yields a charset iconv DOES know; otherwise leave it for the
// detection pass. Never touches a charset iconv already supports.
function aliasUnsupported(cs: string | null): string | null {
  if (cs == null) return null;
  const c = cs.trim().toLowerCase();
  if (iconv.encodingExists(c)) return null;
  const stripped = c.replace(/[-_ ]?[ie]$/, "");
  if (stripped !== c && iconv.encodingExists(stripped)) return stripped;
  return null;
}

/**
 * Decode-safe parse. Always returns a ParsedMail; never throws on charset
 * issues and falls back to the plain parse when a repair doesn't actually help.
 */
export async function parseMail(source: Buffer): Promise<ParsedMail> {
  // Pass 1 — deterministically remap unsupported labels (iso-8859-8-i, …).
  const aliased = rewriteTextCharsets(source, aliasUnsupported);
  const base = aliased ?? source;
  const parsed = await simpleParser(base);
  if (!parsedLooksBroken(parsed)) return parsed;

  // Pass 2 — still broken: the charset was missing or mislabeled. Detect from
  // the raw bytes and force it onto any part that's missing/unsupported/utf8.
  const det = jschardet.detect(source);
  const enc = det?.encoding?.trim();
  if (!enc || isUtf8OrAscii(enc) || !iconv.encodingExists(enc)) return parsed;

  const forced = rewriteTextCharsets(base, (cs) => {
    if (cs == null) return enc; // missing → add detected
    const c = cs.trim().toLowerCase();
    if (!iconv.encodingExists(c) || isUtf8OrAscii(c)) return enc; // mislabeled → replace
    return null; // a good, supported charset — trust it
  });
  if (!forced) return parsed;

  const reparsed = await simpleParser(forced);
  // Only accept the re-parse if it's strictly less broken than the original.
  if (parsedLooksBroken(reparsed)) return parsed;
  return reparsed;
}
