import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getAccountById, markAccountStarted } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// The user pressed "start" on the empty Chats screen — flip the onboarding gate so
// the app stops waiting and begins its normal auto-sync from now on. Idempotent:
// markAccountStarted only stamps started_at when it's still NULL, so the first
// start time is preserved across reloads/devices. The wipe route resets it again.
export async function POST() {
  const current = await getSessionAccount();
  if (!current) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  markAccountStarted(current.id);
  const updated = getAccountById(current.id) ?? current;
  return NextResponse.json({ ok: true, account: accountDTO(updated) });
}
