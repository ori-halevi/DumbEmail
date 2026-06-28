import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { simpleParser } from "mailparser";
import { requireActiveAccount } from "@/lib/auth/session";
import { withPooledClient } from "@/lib/imap/pool";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * SPIKE (throwaway) — zero-state attachment fetch. Attachment bytes aren't synced
 * into OPFS, and the browser can't GET them from the server (no cache + the cred
 * lives in the browser), so the client POSTs (mailbox, uid, index) + creds here;
 * the relay pulls the message from IMAP, extracts the part, and returns its bytes
 * (base64) for the client to turn into a blob URL. Server stores nothing.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    mailbox?: string;
    uid?: number;
    index?: number;
    creds?: ClientCredsPayload;
  };
  if (!body.mailbox || body.uid == null || body.index == null) {
    return NextResponse.json({ error: "mailbox/uid/index required" }, { status: 400 });
  }
  // Validate the numeric args: each call opens an IMAP connection and base64-inflates
  // a (possibly large) attachment into RAM, so a non-integer/negative uid/index must
  // not reach IMAP, and the per-account throttle bounds connection churn + memory.
  if (!Number.isInteger(body.uid) || body.uid <= 0 || !Number.isInteger(body.index) || body.index < 0) {
    return NextResponse.json({ error: "uid/index invalid" }, { status: 400 });
  }
  const limited = accountRateLimit(account.id, "attachment", { limit: 120, windowMs: 60_000 });
  if (limited) return limited;

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  // Capture the validated args as consts so their narrowing survives into the
  // pooled-client closure below (TS widens captured `body` fields back otherwise).
  const mailbox = body.mailbox;
  const uid = body.uid;
  const index = body.index;
  try {
    return await withPooledClient(acct, async (client) => {
      const lock = await client.getMailboxLock(mailbox);
      try {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) {
          return NextResponse.json({ error: "message not found" }, { status: 404 });
        }
        const parsed = await simpleParser(msg.source);
        const att = parsed.attachments?.[index];
        if (!att) return NextResponse.json({ error: "attachment not found" }, { status: 404 });
        return NextResponse.json({
          ok: true,
          filename: att.filename ?? "attachment",
          contentType: att.contentType ?? "application/octet-stream",
          contentId: att.contentId ?? null,
          dataBase64: Buffer.from(att.content).toString("base64"),
        });
      } finally {
        lock.release();
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-attachment נכשל: ${msg}` }, { status: 502 });
  }
}
