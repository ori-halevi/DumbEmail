import { NextResponse } from "next/server";
import { z } from "zod";
import {
  clearSession,
  getSessionAccount,
  removeAccountFromSession,
} from "@/lib/auth/session";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

const schema = z.object({ all: z.boolean().optional() }).optional();

// Log out. By default this only removes the ACTIVE account — the others stay
// signed in and the session falls back to one of them (`active` in the response,
// null when none remain). `{ all: true }` tears down every account at once.
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  const all = parsed.success ? parsed.data?.all ?? false : false;

  if (all) {
    await clearSession();
    return NextResponse.json({ ok: true, active: null });
  }

  const current = await getSessionAccount();
  if (!current) {
    await clearSession();
    return NextResponse.json({ ok: true, active: null });
  }
  const next = await removeAccountFromSession(current.id);
  // `removed` lets a zero-state client drop exactly the logged-out mailbox's
  // browser-held credentials (keyed by email) while keeping the others'.
  return NextResponse.json({
    ok: true,
    active: next ? accountDTO(next) : null,
    removed: current.email,
  });
}
