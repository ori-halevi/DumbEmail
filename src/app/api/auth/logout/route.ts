import { NextResponse } from "next/server";
import { z } from "zod";
import {
  clearSession,
  getSessionAccount,
  removeAccountFromSession,
  sessionAccountIdByEmail,
} from "@/lib/auth/session";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

const schema = z
  .object({ all: z.boolean().optional(), email: z.string().optional() })
  .optional();

// Log out. By default this removes ONE account — the one the caller names by
// `email` (what the UI showed the user), or — legacy — the active account. The
// others stay signed in and the session falls back to one of them (`active` in the
// response, null when none remain). `{ all: true }` tears down every account.
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  const all = parsed.success ? parsed.data?.all ?? false : false;
  const wanted = parsed.success ? parsed.data?.email : undefined;

  if (all) {
    await clearSession();
    return NextResponse.json({ ok: true, active: null });
  }

  // Target the explicitly-named account (validated to be in THIS session) so a
  // single-account logout always hits the mailbox the user actually chose, even if
  // the active pointer has drifted. An unknown email means it's already gone from
  // the session — leave the active account alone and just let the client drop the
  // named mailbox's local creds.
  if (wanted) {
    const removed = wanted.trim().toLowerCase();
    const id = await sessionAccountIdByEmail(removed);
    if (!id) {
      const current = await getSessionAccount();
      return NextResponse.json({
        ok: true,
        active: current ? accountDTO(current) : null,
        removed,
      });
    }
    const next = await removeAccountFromSession(id);
    return NextResponse.json({
      ok: true,
      active: next ? accountDTO(next) : null,
      removed,
    });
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
