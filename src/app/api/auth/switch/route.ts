import { NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import { switchActiveAccount } from "@/lib/auth/session";
import { getAccountPrefs } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";
import { PREFS_COOKIE, parsePrefsCookie, prefsForAccountSwitch } from "@/lib/prefs/prefs";

export const runtime = "nodejs";

const schema = z.object({ accountId: z.string().min(1) });

// Switch the active account (Telegram-style toggle). The credentials of every
// added account already live encrypted in the DB, so this is just re-pointing
// the session — no password re-entry.
//
// The prefs cookie is rewritten so the reload paints with no flash, but only the
// ACCOUNT half comes from the target mailbox. The device half — theme, language,
// sync cadence — is carried over from the cookie this device already had: one
// person with five mailboxes is still one person with one screen, and the app
// changing colour because you looked at your other inbox is the bug this fixes.
// See prefsForAccountSwitch.
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });

  const account = await switchActiveAccount(parsed.data.accountId);
  if (!account)
    return NextResponse.json({ error: "החשבון אינו מחובר" }, { status: 400 });

  const store = await cookies();
  const prefs = prefsForAccountSwitch(
    parsePrefsCookie(store.get(PREFS_COOKIE)?.value),
    getAccountPrefs(account.id),
  );
  store.set(PREFS_COOKIE, JSON.stringify(prefs), {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  return NextResponse.json({ ok: true, account: accountDTO(account) });
}
