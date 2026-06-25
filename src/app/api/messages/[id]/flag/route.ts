import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { getMessage } from "@/lib/db/queries";
import { setMessageFlag } from "@/lib/imap/sync";
import { messageDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

const schema = z.object({ flagged: z.boolean() });

// Star / unstar a message (mirrors \Flagged to IMAP, best-effort).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });
  }

  try {
    await setMessageFlag(account, id, parsed.data.flagged);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  const row = getMessage(account.id, id);
  if (!row) return NextResponse.json({ error: "הודעה לא נמצאה" }, { status: 404 });
  return NextResponse.json({ ok: true, message: messageDTO(row) });
}
