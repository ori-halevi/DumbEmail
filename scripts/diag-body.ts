/* Body-pipeline diagnostic — answers "why did this mail render as PLAIN TEXT?"
 *
 * Runs a raw .eml through the exact chain the app uses on a thread open
 * (parseMail → splitQuotedHtml → sanitizeEmailHtml, plus the messageDTO
 * extractors) and prints where — if anywhere — the HTML body is lost. A message
 * shows as text iff the DTO's bodyHtml is null, so this tells you whether the
 * mail itself is to blame or the fetch/transport is.
 *
 * It also parses TRUNCATED prefixes of the same source: a partial fetch of a
 * multipart/alternative mail (text part first, html part second) parses into a
 * text-only body, which openThread would then persist with has_body = 1 —
 * permanently, since getMessagesMissingBody only re-fetches has_body = 0 rows.
 *
 * Run: npx tsx scripts/diag-body.ts "TEMP/some.eml"
 */
import { readFileSync } from "node:fs";
import { parseMail } from "../src/lib/mail/parse";
import { sanitizeEmailHtml, htmlToText } from "../src/lib/mail/html";
import { splitQuotedHtml, splitQuotedText, previewQuote, parseQuoteChain } from "../src/lib/mail/quote";
import { extractOtp, extractTracking, extractReceiptTotal } from "../src/lib/mail/inspect";

const file = process.argv[2];
if (!file) {
  console.error('usage: tsx scripts/diag-body.ts "<file.eml>"');
  process.exit(1);
}

const time = <T,>(label: string, fn: () => T): T => {
  const t0 = Date.now();
  const v = fn();
  console.log(`  ${label}: ${Date.now() - t0}ms`);
  return v;
};

async function main() {
  const raw = readFileSync(file);
  console.log(`raw bytes: ${raw.length}`);

  // ── The whole-message parse (what openThread stores) ──────────────────────
  const parsed = await parseMail(raw);
  const html = typeof parsed.html === "string" ? parsed.html : null;
  const text = parsed.text ?? null;
  console.log(`parsed.html: ${html ? `${html.length} chars` : "NULL  ← would store text-only"}`);
  console.log(`parsed.text: ${text ? `${text.length} chars` : "NULL"}`);
  console.log(`attachments: ${(parsed.attachments ?? []).length}`);

  // ── The serializer (what the bubble actually renders) ─────────────────────
  if (html) {
    const split = splitQuotedHtml(html);
    console.log(`split.visible: ${split.visible ? `${split.visible.length} chars` : "EMPTY"}`);
    console.log(`split.quoted:  ${split.quoted ? `${split.quoted.length} chars` : "EMPTY"}`);
    const opts = { resolveCid: () => null, blockRemoteImages: true };
    const clean = time("sanitize(fidelity)", () =>
      sanitizeEmailHtml(split.visible, { ...opts, fidelity: true }) || null,
    );
    console.log(`  → bodyHtml: ${clean ? `${clean.length} chars (renders RICH)` : "NULL (renders TEXT)"}`);
    time("sanitize(colours-only)", () => sanitizeEmailHtml(split.visible, opts));
    time("htmlToText", () => htmlToText(html));
  }

  // ── The per-message extractors, on the same body (ReDoS / stall check) ────
  const t = text ?? "";
  time("splitQuotedText", () => splitQuotedText(t));
  time("extractOtp", () => extractOtp(t));
  time("extractTracking", () => extractTracking(t));
  time("extractReceiptTotal", () => extractReceiptTotal(t));
  time("previewQuote", () => previewQuote(t));
  time("parseQuoteChain", () => parseQuoteChain(t));

  // ── A truncated fetch: where does the html part disappear? ────────────────
  console.log("truncated-source parse (a partial/aborted body fetch):");
  for (const frac of [0.1, 0.15, 0.2, 0.5, 1]) {
    const cut = raw.subarray(0, Math.floor(raw.length * frac));
    const p = await parseMail(cut);
    const h = typeof p.html === "string" ? p.html.length : null;
    console.log(
      `  ${String(Math.round(frac * 100)).padStart(3)}% (${cut.length}b): ` +
        `text=${p.text ? p.text.length : "NULL"} html=${h ?? "NULL  ← degrades to text-only"}`,
    );
  }
}

void main();
