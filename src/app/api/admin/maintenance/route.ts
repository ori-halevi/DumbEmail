import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { isActiveAdmin } from "@/lib/auth/admin";
import { purgeSuspendedAccounts, vacuumDb } from "@/lib/db/queries";

export const runtime = "nodejs";

// Maintenance actions on the server database. Admin-only (ADMIN_EMAILS). None of
// these touch the users' mailboxes on their providers. (There is deliberately no
// "clear a user's cache": the server holds no mail cache in zero-state, so it
// would be a no-op.)
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("vacuum") }),
  z.object({ action: z.literal("purgeSuspended") }),
]);

export async function POST(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isActiveAdmin(account))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "פעולה לא תקינה" }, { status: 400 });

  switch (parsed.data.action) {
    case "vacuum":
      vacuumDb();
      return NextResponse.json({ ok: true });
    case "purgeSuspended": {
      const removed = purgeSuspendedAccounts();
      return NextResponse.json({ ok: true, removed });
    }
  }
}
