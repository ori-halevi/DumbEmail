import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { listGroupThreads } from "@/lib/db/queries";
import { groupThreadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// Group conversations (2+ other participants), listed by topic for the Groups tab.
export async function GET() {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const groups = listGroupThreads(account.id).map(groupThreadDTO);
  return NextResponse.json({ groups });
}
