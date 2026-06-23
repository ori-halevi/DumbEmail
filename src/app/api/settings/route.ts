import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { getAccountPrefs, saveAccountPrefs } from "@/lib/db/queries";

export const runtime = "nodejs";

// Per-account UI preferences (language + theme). Available to any logged-in
// account (including 'pending') — prefs aren't gated behind approval.
const schema = z.object({
  lang: z.enum(["system", "en", "he"]).optional(),
  theme: z.enum(["midnight", "forest", "plum", "light"]).optional(),
  autoSync: z.boolean().optional(),
  syncIntervalSec: z.union([z.literal(30), z.literal(60), z.literal(180), z.literal(300)]).optional(),
  enterToSend: z.boolean().optional(),
  signature: z.string().max(2000).optional(),
});

export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  return NextResponse.json({ prefs: getAccountPrefs(account.id) });
}

export async function PUT(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "העדפות לא תקינות" }, { status: 400 });

  // Merge the patch over what's stored so a partial update never drops a field.
  const merged = { ...getAccountPrefs(account.id), ...parsed.data };
  saveAccountPrefs(account.id, merged);
  return NextResponse.json({ ok: true, prefs: merged });
}
