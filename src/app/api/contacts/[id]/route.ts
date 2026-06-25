import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { deleteContact } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 120;

// Delete a whole contact and every 1:1 topic with them: move the server copies
// to the user's Trash (best-effort), then purge it all from the cache. Groups the
// contact only takes part in are left intact, and the other side keeps its copy.
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id } = await params;
  try {
    await deleteContact(account, id);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
