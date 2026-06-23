import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import { getAccountById, setAccountStatus } from "@/lib/db/queries";
import { adminAccountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// Approve / suspend / re-pend an account. Admin-only (ADMIN_EMAILS).
const schema = z.object({
  status: z.enum(["active", "pending", "suspended"]),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isAdminEmail(account.email))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const { id } = await params;
  const target = getAccountById(id);
  if (!target) return NextResponse.json({ error: "חשבון לא נמצא" }, { status: 404 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "סטטוס לא תקין" }, { status: 400 });

  // Guard against the admin locking themselves out by suspending their own login.
  if (target.id === account.id && parsed.data.status !== "active")
    return NextResponse.json(
      { error: "אי אפשר להשעות את חשבון המנהל שמחובר כעת" },
      { status: 400 },
    );

  setAccountStatus(id, parsed.data.status);
  return NextResponse.json({ ok: true, account: adminAccountDTO(getAccountById(id)!) });
}
