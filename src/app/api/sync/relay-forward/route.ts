import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { forwardMessages } from "@/lib/smtp/send";
import { hydrateAccountRow, insertRow, rekeyRows, type Row } from "@/lib/imap/relay-hydrate";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { stableId } from "@/lib/sync/stable-id";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_MESSAGE_IDS = 50;
const MAX_RECIPIENTS = 100;

/**
 * SPIKE (throwaway) — zero-state FORWARD. Client ships the source message rows
 * (with bodies) + any existing target (contact/thread + its messages) it holds;
 * the relay hydrates a :memory: DB, runs the existing `forwardMessages`, then
 * re-keys the target contact/thread/messages to the client's stable id scheme and
 * returns them for the client to persist. Server stores nothing.
 * (Attachments on the source aren't synced to OPFS yet, so inline/eml forwards
 * carry text/HTML only for now.)
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    messageIds?: string[];
    threadId?: string;
    contactId?: string;
    to?: { address: string; name: string | null }[];
    mode?: "inline" | "plain" | "eml";
    note?: string;
    noteHtml?: string | null;
    fromAddress?: string;
    sendAsAddresses?: string[]; // see resolveFrom
    sourceMessages?: Row[];
    targetContact?: Row | null;
    targetThread?: Row | null;
    targetMessages?: Row[];
    creds?: ClientCredsPayload;
  };
  if (!body.messageIds?.length || !body.mode) {
    return NextResponse.json({ error: "messageIds/mode required" }, { status: 400 });
  }
  const limited = accountRateLimit(account.id, "forward", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  if (body.messageIds.length > MAX_MESSAGE_IDS || (body.to && body.to.length > MAX_RECIPIENTS)) {
    return NextResponse.json({ error: "יותר מדי הודעות או נמענים." }, { status: 413 });
  }

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    for (const m of body.sourceMessages ?? []) insertRow(mem, "messages", m, account.id);
    if (body.targetContact) insertRow(mem, "contacts", body.targetContact, account.id);
    if (body.targetThread) insertRow(mem, "threads", body.targetThread, account.id);
    for (const m of body.targetMessages ?? []) insertRow(mem, "messages", m, account.id);

    const { threadId, contactId } = await runWithDb(mem, () =>
      forwardMessages(acct, {
        messageIds: body.messageIds!,
        threadId: body.threadId,
        contactId: body.contactId,
        to: body.to?.map((r) => ({ address: r.address, name: r.name ?? null })),
        mode: body.mode!,
        note: body.note,
        noteHtml: body.noteHtml,
        fromAddress: body.fromAddress,
        sendAsAddresses: body.sendAsAddresses,
      }),
    );

    // Read the resulting target + its messages, re-key to the stable scheme.
    const contacts = mem.prepare(`SELECT * FROM contacts WHERE id = ?`).all(contactId) as Row[];
    const threads = mem.prepare(`SELECT * FROM threads WHERE id = ?`).all(threadId) as Row[];
    const messages = mem
      .prepare(`SELECT * FROM messages WHERE thread_id = ?`)
      .all(threadId) as Row[];
    rekeyRows(account.id, contacts, threads, messages);

    return NextResponse.json({
      ok: true,
      threadId: stableId(account.id, "thread", String(threads[0]?.thread_key ?? threadId)),
      contactId: stableId(account.id, "contact", String(contacts[0]?.email ?? contactId)),
      raw: { contacts, threads, messages },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-forward נכשל: ${msg}` }, { status: 502 });
  } finally {
    mem.close();
  }
}
