import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import { getAccountById, setAccountDisplayName } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ account: null }, { status: 401 });
  return NextResponse.json({
    account: accountDTO(account),
    isAdmin: isAdminEmail(account.email),
  });
}

// Edit the logged-in account's own profile (currently just the display name —
// the name shown on mail the user sends). Available to any logged-in account.
const schema = z.object({
  displayName: z.string().max(120).optional(),
});

export async function PATCH(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });

  if (parsed.data.displayName !== undefined)
    setAccountDisplayName(account.id, parsed.data.displayName);

  const updated = getAccountById(account.id)!;
  return NextResponse.json({
    ok: true,
    account: accountDTO(updated),
    isAdmin: isAdminEmail(updated.email),
  });
}
