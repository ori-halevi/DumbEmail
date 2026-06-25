import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { accountRateLimit } from "@/lib/security/route-limit";
import { backfillAccount } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 120;

// Pull an older window of messages — the "load older" / scroll-back action.
export async function POST() {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  const limited = accountRateLimit(account.id, "older", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  try {
    const { inserted, done } = await backfillAccount(account);
    return NextResponse.json({ ok: true, newCount: inserted, done });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `טעינת היסטוריה נכשלה: ${msg}` }, { status: 502 });
  }
}
