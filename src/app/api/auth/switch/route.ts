import { NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import { switchActiveAccount } from "@/lib/auth/session";
import { getAccountPrefs } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";
import { DEFAULT_PREFS, PREFS_COOKIE, sanitizePrefs } from "@/lib/prefs/prefs";

export const runtime = "nodejs";

const schema = z.object({ accountId: z.string().min(1) });

// Switch the active account (Telegram-style toggle). The credentials of every
// added account already live encrypted in the DB, so this is just re-pointing
// the session — no password re-entry. We also rewrite the prefs cookie to the
// target account's saved theme/language so a reload paints correctly with no flash.
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });

  const account = await switchActiveAccount(parsed.data.accountId);
  if (!account)
    return NextResponse.json({ error: "החשבון אינו מחובר" }, { status: 400 });

  const prefs = { ...DEFAULT_PREFS, ...sanitizePrefs(getAccountPrefs(account.id)) };
  const store = await cookies();
  store.set(PREFS_COOKIE, JSON.stringify(prefs), {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  return NextResponse.json({ ok: true, account: accountDTO(account) });
}
