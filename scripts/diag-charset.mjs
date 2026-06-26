// Charset diagnostic — fetch the RAW bytes of a message straight from IMAP and
// decide WHERE the Hebrew text broke: at the sender (already U+FFFD on the
// server, unrecoverable) or in our decode (intact 8-bit bytes, fixable).
//
// Run from the project root so node resolves imapflow/mailparser/iconv/jschardet:
//
//   IMAP_EMAIL="you@gmail.com" IMAP_PASSWORD="app-password" node diag-charset.mjs
//
// Optional env: IMAP_HOST (default imap.gmail.com), IMAP_PORT (993),
//   SENDER (default cs@dan.co.il), MAILBOX (default: scan common ones).
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import iconv from "iconv-lite";
import jschardet from "jschardet";

const EMAIL = process.env.IMAP_EMAIL;
const PASS = process.env.IMAP_PASSWORD;
const HOST = process.env.IMAP_HOST || "imap.gmail.com";
const PORT = Number(process.env.IMAP_PORT || 993);
const SENDER = process.env.SENDER || "cs@dan.co.il";

if (!EMAIL || !PASS) {
  console.error("Missing IMAP_EMAIL / IMAP_PASSWORD env vars.");
  process.exit(1);
}

function hexDump(buf, max = 256) {
  const slice = buf.subarray(0, max);
  const lines = [];
  for (let i = 0; i < slice.length; i += 16) {
    const chunk = slice.subarray(i, i + 16);
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const asc = [...chunk].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    lines.push(hex.padEnd(48) + " | " + asc);
  }
  return lines.join("\n");
}

// Pull the raw body bytes of EVERY text/* part out of a full RFC822 buffer,
// handling nested multipart (alternative inside mixed) by collecting every
// boundary declared anywhere in the message and splitting on all of them.
// Honors Content-Transfer-Encoding so QP/base64 bodies become their real bytes
// BEFORE we look at the charset. Returns an array of {bytes,charset,cte,ctype}.
function extractTextParts(source) {
  const bin = source.toString("latin1");
  // Every boundary token declared anywhere (top + nested multiparts).
  const boundaries = [...bin.matchAll(/boundary="?([^"\r\n;]+)"?/gi)].map((m) => m[1]);
  let segments = [bin];
  for (const b of boundaries) {
    const delim = "--" + b;
    segments = segments.flatMap((s) => s.split(delim));
  }

  const out = [];
  for (const seg of segments) {
    const he = seg.indexOf("\r\n\r\n");
    if (he < 0) continue;
    const headers = seg.slice(0, he);
    const body = seg.slice(he + 4);
    const ct = /Content-Type:\s*([^\r\n;]+)/i.exec(headers);
    const ctype = ct ? ct[1].trim().toLowerCase() : "";
    if (!ctype.startsWith("text/")) continue;
    const cs = /charset="?([^"\r\n;]+)"?/i.exec(headers);
    const cteM = /Content-Transfer-Encoding:\s*([^\r\n;]+)/i.exec(headers);
    const cte = cteM ? cteM[1].trim().toLowerCase() : "7bit";
    const trimmed = body.replace(/^\s+|\s+$/g, "");
    let bytes;
    if (cte === "base64") {
      bytes = Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
    } else if (cte === "quoted-printable") {
      bytes = decodeQP(trimmed);
    } else {
      bytes = Buffer.from(body, "latin1"); // raw 8-bit, preserved
    }
    if (bytes.length) out.push({ bytes, charset: cs ? cs[1] : null, cte, ctype });
  }
  return out;
}

function decodeQP(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "=") {
      const hex = s.substr(i + 1, 2);
      if (hex === "\r\n" || /^\r|\n/.test(hex)) { i += 2; continue; } // soft break
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) { out.push(parseInt(hex, 16)); i += 2; continue; }
    }
    out.push(s.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

const client = new ImapFlow({
  host: HOST, port: PORT, secure: PORT === 993,
  auth: { user: EMAIL, pass: PASS }, logger: false,
});

const candidates = ["windows-1255", "iso-8859-8", "utf-8", "windows-1256", "iso-8859-1"];

async function scanMailbox(mailbox) {
  let lock;
  try {
    lock = await client.getMailboxLock(mailbox);
  } catch {
    return false;
  }
  try {
    const uids = await client.search({ from: SENDER }, { uid: true });
    if (!uids || !uids.length) {
      console.log(`  [${mailbox}] no messages from ${SENDER}`);
      return false;
    }
    console.log(`\n=== [${mailbox}] found ${uids.length} message(s) from ${SENDER}: uids ${uids.join(", ")} ===`);
    for (const uid of uids.slice(-3)) {
      const full = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!full || !full.source) continue;
      const src = full.source;
      console.log(`\n----- UID ${uid} (raw source ${src.length} bytes) -----`);

      // 1) Is the corruption ALREADY on the server? U+FFFD == EF BF BD in UTF-8.
      const replIdx = src.indexOf(Buffer.from([0xef, 0xbf, 0xbd]));
      console.log("Raw contains U+FFFD bytes (EF BF BD)?  ->", replIdx >= 0 ? `YES at offset ${replIdx} (UNRECOVERABLE: sender sent garbage)` : "no");
      const qmarkRun = /\?{3,}/.test(src.toString("latin1"));
      console.log("Raw contains '???' runs?               ->", qmarkRun ? "YES (sender may have sent literal ?)" : "no");

      // 2) Every text/* part: declared charset + CTE + raw body bytes.
      const parts = extractTextParts(src);
      if (!parts.length) {
        console.log("(no text/* part found by raw splitter — see top-level Content-Type)");
        const topCT = /Content-Type:[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/i.exec(src.toString("latin1"));
        console.log("Top Content-Type:", topCT ? topCT[0].replace(/\s+/g, " ").slice(0, 160) : "(none)");
      }
      // Show the RAW header block of each text part verbatim (CR/LF visible) so
      // we can see header folding — the thing that breaks a single-line regex.
      {
        const bin = src.toString("latin1");
        const re = /Content-Type:\s*text\/[\s\S]{0,200}/gi;
        let m, n = 0;
        while ((m = re.exec(bin)) && n < 4) {
          n++;
          console.log(`\n  raw Content-Type block #${n} (escaped):`);
          console.log("    " + JSON.stringify(m[0].slice(0, 200)));
        }
      }
      parts.forEach((part, pi) => {
        // Only dump parts that actually carry high (8-bit / non-ASCII) bytes —
        // those are where a Hebrew charset issue would live.
        const hasHigh = part.bytes.some((b) => b >= 0x80);
        console.log(`\n  >> part #${pi} ${part.ctype} | charset=${part.charset ?? "(NONE)"} | cte=${part.cte} | ${part.bytes.length} bytes | has8bit=${hasHigh}`);
        if (!hasHigh) {
          console.log("     (pure ASCII — not the source of Hebrew mojibake)");
          return;
        }
        console.log("     jschardet ->", JSON.stringify(jschardet.detect(part.bytes)));
        console.log("     hex dump (first 96 of the 8-bit region):");
        const firstHigh = part.bytes.findIndex((b) => b >= 0x80);
        const from = Math.max(0, firstHigh - 8);
        console.log(hexDump(part.bytes.subarray(from, from + 96), 96).split("\n").map((l) => "       " + l).join("\n"));
        console.log("     candidate decodes around that region:");
        for (const enc of candidates) {
          if (!iconv.encodingExists(enc)) continue;
          const txt = iconv.decode(part.bytes.subarray(from, from + 80), enc).replace(/\s+/g, " ").trim();
          console.log(`       ${enc.padEnd(14)}: ${txt}`);
        }
      });

      // 3) What mailparser does today.
      const parsed = await simpleParser(src);
      console.log("\nsimpleParser().text (current) ->", JSON.stringify((parsed.text || "").replace(/\s+/g, " ").trim().slice(0, 90)));
      if (typeof parsed.html === "string") {
        const htmlText = parsed.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        console.log("simpleParser().html (text-only) ->", JSON.stringify(htmlText.slice(0, 90)));
      }
    }
    return true;
  } finally {
    if (lock) lock.release();
  }
}

await client.connect();
console.log(`Connected to ${HOST} as ${EMAIL}. Searching for ${SENDER}...`);
const explicit = process.env.MAILBOX;
const boxes = explicit ? [explicit] : ["INBOX", "[Gmail]/All Mail", "[Gmail]/Spam"];
let found = false;
for (const b of boxes) {
  const ok = await scanMailbox(b).catch((e) => { console.log(`  [${b}] error: ${e.message}`); return false; });
  found = found || ok;
}
if (!found) console.log("\nNo matching messages found in scanned mailboxes.");
await client.logout();
