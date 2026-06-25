import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { deleteDraft, getDraft, getThread, saveDraft } from "@/lib/db/queries";

export const runtime = "nodejs";

// Per-thread unsent draft: GET to restore, PUT to autosave, DELETE on send.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  return NextResponse.json({ html: getDraft(account.id, id) });
}

// Cap the draft so a user can't grow their own cache without bound (the only
// other limit is the 16MB middleware body cap).
const schema = z.object({ html: z.string().max(2_000_000) });

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getThread(account.id, id)) {
    return NextResponse.json({ error: "שרשור לא נמצא" }, { status: 404 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });
  if (parsed.data.html.trim()) saveDraft(account.id, id, parsed.data.html);
  else deleteDraft(account.id, id);
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  deleteDraft(account.id, id);
  return NextResponse.json({ ok: true });
}
