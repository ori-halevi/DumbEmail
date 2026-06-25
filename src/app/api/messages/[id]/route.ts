import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { deleteMessage } from "@/lib/imap/sync";

export const runtime = "nodejs";

// "Delete for me" — move the message to the user's own Trash (best-effort
// IMAP), then drop it from the cache. Never deletes the recipient's copy.
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id } = await params;
  try {
    await deleteMessage(account, id);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
