"use client";

import { relayPost } from "./relay";
import { saveFile } from "./save-file";

// Taking mail OUT of the app, in the formats the rest of the world reads.
//
// A PDF is what most people recognise, and it is a picture of a message: you
// cannot reply to it, search its headers, or import it anywhere. These two are
// the message itself —
//
//   .eml   one message, exactly as it arrived (RFC 5322). Opens in Thunderbird,
//          Outlook, Apple Mail; can be imported straight back into a mailbox.
//   .mbox  a conversation as a file of messages (the format a Google Takeout
//          export comes in, and what every importer expects).
//
// Both are built from the RAW bytes IMAP holds (see /api/sync/relay-raw), never
// from what we display: anything we re-rendered would be our version of the
// mail, and an export whose point is fidelity cannot afford that.

/** TextEncoder's output is typed loosely enough that Blob rejects it. */
function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const copy = new Uint8Array(new ArrayBuffer(encoded.length));
  copy.set(encoded);
  return copy;
}

interface RawMessage {
  uid: number;
  base64: string;
}

function decode(base64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function fetchRaw(mailbox: string, uids: number[]): Promise<RawMessage[]> {
  const res = await relayPost("/api/sync/relay-raw", { mailbox, uids });
  return Array.isArray(res?.messages) ? (res.messages as RawMessage[]) : [];
}

/** Trim a subject down to something a file system will accept as a name. */
function fileNameFor(subject: string | null | undefined, fallback: string): string {
  // Every separator and control character, not just the forward slash: a
  // subject with a backslash in it would otherwise name a file into a
  // directory that is not there.
  const base = [...(subject ?? "")]
    .map((c) => (c < " " || '\\/:*?"<>|'.includes(c) ? " " : c))
    .join("")
    .trim();
  const short = base.length > 70 ? base.slice(0, 70).trim() : base;
  return short || fallback;
}

/** One message, exactly as it arrived. */
export async function saveEml(
  mailbox: string,
  uid: number,
  subject: string | null,
): Promise<boolean> {
  const [raw] = await fetchRaw(mailbox, [uid]);
  if (!raw) return false;
  const blob = new Blob([decode(raw.base64)], { type: "message/rfc822" });
  return saveFile(blob, `${fileNameFor(subject, "message")}.eml`);
}

// mbox separates messages with a line that starts "From " — so a line INSIDE a
// message that happens to start the same way would split it in two. mboxrd (the
// variant every importer understands) escapes those by prefixing ">", and
// un-escapes on the way back in. Getting this wrong corrupts the export of
// exactly the mails that quote other mails.
function mboxEscape(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  const FROM = [0x46, 0x72, 0x6f, 0x6d, 0x20]; // "From "
  let atLineStart = true;
  for (let i = 0; i < bytes.length; i++) {
    if (atLineStart) {
      // ">>From ", ">From " and "From " all take one more ">".
      let j = i;
      while (j < bytes.length && bytes[j] === 0x3e) j++;
      const isFrom = FROM.every((c, k) => bytes[j + k] === c);
      if (isFrom) out.push(0x3e);
    }
    out.push(bytes[i]);
    atLineStart = bytes[i] === 0x0a;
  }
  const copy = new Uint8Array(new ArrayBuffer(out.length));
  copy.set(out);
  return copy;
}

// The "From " line mbox puts before each message. The address and date in it
// are envelope bookkeeping, not part of the mail — importers read the real
// values from the headers inside.
function fromLine(sender: string | null, when: number): Uint8Array<ArrayBuffer> {
  const who = (sender ?? "unknown").replace(/[\s<>]/g, "") || "unknown";
  const stamp = new Date(when || Date.now()).toUTCString();
  return bytesOf(`From ${who} ${stamp}\n`);
}

/** A whole conversation as one importable mailbox file. */
export async function saveMbox(
  messages: { mailbox: string | null; imapUid: number | null; fromEmail: string | null; orderAt: number }[],
  subject: string | null,
): Promise<{ saved: boolean; exported: number; total: number }> {
  const usable = messages.filter((m) => m.mailbox && m.imapUid);
  if (usable.length === 0) return { saved: false, exported: 0, total: messages.length };

  // Grouped by mailbox: a conversation can span Inbox and Sent, and each folder
  // is a separate IMAP selection.
  const byMailbox = new Map<string, typeof usable>();
  for (const m of usable) {
    const list = byMailbox.get(m.mailbox!) ?? [];
    list.push(m);
    byMailbox.set(m.mailbox!, list);
  }

  const parts: Uint8Array<ArrayBuffer>[] = [];
  let exported = 0;
  for (const [mailbox, list] of byMailbox) {
    // One folder failing (everything in it deleted since the sync, or a cap
    // hit) must not throw away the messages that DID come back from the
    // others — the export says how many it got, so a partial one is honest.
    let raws: RawMessage[] = [];
    try {
      raws = await fetchRaw(
        mailbox,
        list.map((m) => m.imapUid!),
      );
    } catch {
      continue;
    }
    const byUid = new Map(raws.map((r) => [r.uid, r.base64]));
    for (const m of list) {
      const base64 = byUid.get(m.imapUid!);
      if (!base64) continue; // gone from the mailbox since the chat was synced
      parts.push(fromLine(m.fromEmail, m.orderAt));
      parts.push(mboxEscape(decode(base64)));
      // One blank line closes a message, whatever the last one ended with.
      parts.push(bytesOf("\n"));
      exported++;
    }
  }
  if (exported === 0) return { saved: false, exported: 0, total: messages.length };

  const blob = new Blob(parts, { type: "application/mbox" });
  const saved = await saveFile(blob, `${fileNameFor(subject, "conversation")}.mbox`);
  return { saved, exported, total: messages.length };
}
