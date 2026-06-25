import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import {
  getContact,
  setContactArchived,
  setContactCustomName,
  setContactMuted,
  setContactPinned,
  setContactSnoozed,
} from "@/lib/db/queries";
import { setContactInbox, setContactSeen } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 60;

// Patch a contact's local chat state. Any subset of fields may be sent.
const schema = z.object({
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
  archived: z.boolean().optional(),
  // Read/unread is REAL: it mirrors \Seen to IMAP (read = \Seen on every unseen
  // message; unread = \Seen off on just the latest incoming one — one reminder dot).
  seen: z.boolean().optional(),
  snoozedUntil: z.number().int().nullable().optional(),
  // A user-chosen alias (max 120 chars); "" or null clears it (back to the real
  // name). Local-only — never sent over email.
  customName: z.string().max(120).nullable().optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getContact(account.id, id)) {
    return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }

  const p = parsed.data;
  if (p.pinned !== undefined) setContactPinned(account.id, id, p.pinned);
  if (p.muted !== undefined) setContactMuted(account.id, id, p.muted);
  if (p.archived !== undefined) {
    // Real archive: move the 1:1 conversation out of (or back into) the Inbox on
    // the server. The local flag stays as a hint; in_inbox is the source of truth.
    setContactArchived(account.id, id, p.archived);
    await setContactInbox(account, id, !p.archived);
  }
  if (p.seen !== undefined) await setContactSeen(account, id, p.seen);
  if (p.snoozedUntil !== undefined) setContactSnoozed(account.id, id, p.snoozedUntil);
  if (p.customName !== undefined) setContactCustomName(account.id, id, p.customName);
  return NextResponse.json({ ok: true });
}
