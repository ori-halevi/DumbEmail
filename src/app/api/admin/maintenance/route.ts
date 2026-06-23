import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import {
  clearAccountCache,
  getAccountById,
  purgeSuspendedAccounts,
  vacuumDb,
} from "@/lib/db/queries";

export const runtime = "nodejs";

// Maintenance actions on the local cache. Admin-only (ADMIN_EMAILS). None of
// these touch the users' mailboxes on their providers — only the local cache.
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("vacuum") }),
  z.object({ action: z.literal("clearCache"), accountId: z.string().min(1) }),
  z.object({ action: z.literal("purgeSuspended") }),
]);

export async function POST(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isAdminEmail(account.email))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "פעולה לא תקינה" }, { status: 400 });

  switch (parsed.data.action) {
    case "vacuum":
      vacuumDb();
      return NextResponse.json({ ok: true });
    case "clearCache": {
      const target = getAccountById(parsed.data.accountId);
      if (!target) return NextResponse.json({ error: "חשבון לא נמצא" }, { status: 404 });
      clearAccountCache(target.id);
      return NextResponse.json({ ok: true });
    }
    case "purgeSuspended": {
      const removed = purgeSuspendedAccounts();
      return NextResponse.json({ ok: true, removed });
    }
  }
}
