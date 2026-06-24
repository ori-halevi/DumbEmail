import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import {
  getContact,
  setContactArchived,
  setContactCustomName,
  setContactMuted,
  setContactPinned,
  setContactSnoozed,
} from "@/lib/db/queries";

export const runtime = "nodejs";

// Patch a contact's local chat state. Any subset of fields may be sent.
const schema = z.object({
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
  archived: z.boolean().optional(),
  snoozedUntil: z.number().int().nullable().optional(),
  // A user-chosen alias (max 120 chars); "" or null clears it (back to the real
  // name). Local-only — never sent over email.
  customName: z.string().max(120).nullable().optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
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
  if (p.archived !== undefined) setContactArchived(account.id, id, p.archived);
  if (p.snoozedUntil !== undefined) setContactSnoozed(account.id, id, p.snoozedUntil);
  if (p.customName !== undefined) setContactCustomName(account.id, id, p.customName);
  return NextResponse.json({ ok: true });
}
