import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import { getAdminOverview } from "@/lib/db/queries";
import { adminOverviewDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// System-wide counters for the admin Overview tab. Admin-only (ADMIN_EMAILS).
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isAdminEmail(account.email))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  return NextResponse.json({ overview: adminOverviewDTO(getAdminOverview()) });
}
