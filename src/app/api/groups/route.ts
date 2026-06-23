import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { listGroupThreads } from "@/lib/db/queries";
import { groupThreadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// Group conversations (2+ other participants), listed by topic for the Groups tab.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const groups = listGroupThreads(account.id).map(groupThreadDTO);
  return NextResponse.json({ groups });
}
