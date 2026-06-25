import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import {
  getThread,
  setThreadCustomName,
  setThreadMuted,
  setThreadArchived,
} from "@/lib/db/queries";
import { setThreadInbox } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 60;

// Patch a conversation/group's state. The alias and mute are local-only (the 🟡
// layer; nothing is sent). Archive is REAL: it moves the conversation out of the
// Inbox on the server (Gmail: drop the \Inbox label; others: move INBOX→Archive),
// so it's reflected in every client — un-archiving moves it back.
const schema = z.object({
  customName: z.string().max(120).nullable().optional(),
  muted: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getThread(account.id, id)) {
    return NextResponse.json({ error: "שרשור לא נמצא" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }

  if (parsed.data.customName !== undefined) {
    setThreadCustomName(account.id, id, parsed.data.customName);
  }
  if (parsed.data.muted !== undefined) {
    setThreadMuted(account.id, id, parsed.data.muted);
  }
  if (parsed.data.archived !== undefined) {
    // Keep the local flag as a hint, but the real effect is the IMAP move that
    // flips the conversation's Inbox membership (archived = out of the Inbox).
    setThreadArchived(account.id, id, parsed.data.archived);
    await setThreadInbox(account, id, !parsed.data.archived);
  }
  return NextResponse.json({ ok: true });
}
