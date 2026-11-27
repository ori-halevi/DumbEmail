import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { withPooledClient } from "@/lib/imap/pool";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";

export const runtime = "nodejs";
export const maxDuration = 60;

// The message exactly as it arrived — headers, parts, signatures and all.
//
// This is what makes an export of a mail an EXPORT rather than a picture of
// one: a .eml is the message itself, and a .mbox is a pile of them. Nothing
// here is parsed, rendered or trimmed; the bytes IMAP has are the bytes the
// person gets, which is the only version that will still open in a mail client
// years from now.
//
// Several uids per call on purpose: a conversation is exported in one IMAP
// connection instead of one per message.
const MAX_UIDS = 300;
// Enough for a long thread with attachments, bounded so one request cannot pin
// a few hundred megabytes of RAM in the relay.
// Base64 inflates by a third, and the answer is held as a string, as parsed
// JSON and again as bytes on the phone — so the real cost of this number is
// several times itself, on both sides of the loopback.
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    mailbox?: string;
    uids?: number[];
    creds?: ClientCredsPayload;
  };
  const mailbox = body.mailbox;
  const uids = body.uids;
  if (!mailbox || !Array.isArray(uids) || uids.length === 0) {
    return NextResponse.json({ error: "mailbox/uids required" }, { status: 400 });
  }
  if (uids.length > MAX_UIDS) {
    return NextResponse.json({ error: "too many messages" }, { status: 413 });
  }
  if (!uids.every((u) => Number.isInteger(u) && u > 0)) {
    return NextResponse.json({ error: "uid invalid" }, { status: 400 });
  }
  const limited = accountRateLimit(account.id, "raw", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  try {
    return await withPooledClient(acct, async (client) => {
      const lock = await client.getMailboxLock(mailbox);
      try {
        const out: { uid: number; base64: string }[] = [];
        let total = 0;
        for (const uid of uids) {
          if (req.signal.aborted) break;
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
          // fetchOne answers `false` when the uid is gone — moved or deleted
          // since the chat was synced. Skip it rather than fail the export.
          if (!msg || !msg.source) continue;
          total += msg.source.length;
          if (total > MAX_TOTAL_BYTES) {
            return NextResponse.json({ error: "export too large" }, { status: 413 });
          }
          out.push({ uid, base64: msg.source.toString("base64") });
        }
        if (out.length === 0) {
          return NextResponse.json({ error: "message not found" }, { status: 404 });
        }
        return NextResponse.json({ ok: true, messages: out });
      } finally {
        lock.release();
      }
      // The signal: an export is the longest thing this relay does, and someone
      // who backs out of it should stop paying for a pooled connection that is
      // still pulling megabytes nobody is waiting for.
    }, req.signal);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "fetch failed" },
      { status: 502 },
    );
  }
}
