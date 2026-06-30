import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { isActiveAdmin } from "@/lib/auth/admin";
import {
  addPreapproval,
  removePreapproval,
  listPreapprovals,
  getAccountByEmail,
} from "@/lib/db/queries";

export const runtime = "nodejs";

// Operator pre-approvals: an allowlist of emails cleared to skip the approval gate
// BEFORE the person has signed up (no account row exists yet). The login route
// consumes a match to admit that first login as 'active'. Admin-only (ADMIN_EMAILS).

async function requireAdmin() {
  const account = await getSessionAccount();
  if (!account) return { error: NextResponse.json({ error: "לא מחובר" }, { status: 401 }) };
  if (!isActiveAdmin(account))
    return { error: NextResponse.json({ error: "אין הרשאה" }, { status: 403 }) };
  return { account };
}

export async function GET() {
  const gate = await requireAdmin();
  if (gate.error) return gate.error;
  return NextResponse.json({
    preapprovals: listPreapprovals().map((p) => ({ email: p.email, createdAt: p.created_at })),
  });
}

const schema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: Request) {
  const gate = await requireAdmin();
  if (gate.error) return gate.error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "כתובת אימייל לא תקינה" }, { status: 400 });

  // Pre-approval only makes sense before an account exists; if one already does,
  // the admin should approve it directly from the users list instead.
  if (getAccountByEmail(parsed.data.email))
    return NextResponse.json({ error: "כבר קיים חשבון לכתובת הזו" }, { status: 409 });

  addPreapproval(parsed.data.email);
  return NextResponse.json({
    ok: true,
    preapprovals: listPreapprovals().map((p) => ({ email: p.email, createdAt: p.created_at })),
  });
}

export async function DELETE(req: Request) {
  const gate = await requireAdmin();
  if (gate.error) return gate.error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "כתובת אימייל לא תקינה" }, { status: 400 });

  removePreapproval(parsed.data.email);
  return NextResponse.json({
    ok: true,
    preapprovals: listPreapprovals().map((p) => ({ email: p.email, createdAt: p.created_at })),
  });
}
