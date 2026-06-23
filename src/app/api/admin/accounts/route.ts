import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import { listAccountStats } from "@/lib/db/queries";
import { adminAccountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// List every account (with cached-data counts) for the admin dashboard.
// Admin-only (ADMIN_EMAILS).
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isAdminEmail(account.email))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  return NextResponse.json({ accounts: listAccountStats().map(adminAccountDTO) });
}
