import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { accountRateLimit } from "@/lib/security/route-limit";
import { searchAndImport } from "@/lib/imap/sync";

export const runtime = "nodejs";
export const maxDuration = 60;

// Search the whole mailbox on the server (IMAP SEARCH), importing the freshest
// matches that weren't synced yet. Repeated calls page through older matches.
export async function POST(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  const limited = accountRateLimit(account.id, "rsearch", { limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  let body: { q?: string; max?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });
  }
  const q = (body.q ?? "").trim();
  if (q.length < 2)
    return NextResponse.json({ error: "החיפוש קצר מדי" }, { status: 400 });
  const max = Math.min(Math.max(Math.floor(Number(body.max) || 40), 1), 500);

  try {
    const { imported, more } = await searchAndImport(account, q, max);
    return NextResponse.json({ ok: true, imported, more });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `החיפוש בשרת נכשל: ${msg}` }, { status: 502 });
  }
}
