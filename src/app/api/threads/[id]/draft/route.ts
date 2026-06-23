import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { deleteDraft, getDraft, getThread, saveDraft } from "@/lib/db/queries";

export const runtime = "nodejs";

// Per-thread unsent draft: GET to restore, PUT to autosave, DELETE on send.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const { id } = await params;
  return NextResponse.json({ html: getDraft(account.id, id) });
}

const schema = z.object({ html: z.string() });

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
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
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const { id } = await params;
  deleteDraft(account.id, id);
  return NextResponse.json({ ok: true });
}
