import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { accountRateLimit } from "@/lib/security/route-limit";
import { syncAccount } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 120;

// Pull new mail (and the initial recent batch on first call after login).
export async function POST() {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  const limited = accountRateLimit(account.id, "sync", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  try {
    const newCount = await syncAccount(account);
    return NextResponse.json({ ok: true, newCount });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `סנכרון נכשל: ${msg}` }, { status: 502 });
  }
}
