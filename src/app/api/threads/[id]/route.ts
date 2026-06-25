import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { deleteThread } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 120;

// Delete a whole topic or group (both are threads): move every server copy to
// the user's Trash (best-effort), then purge it from the cache so it can't come
// back on a re-sync. Never deletes the other side's copy.
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id } = await params;
  try {
    await deleteThread(account, id);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
