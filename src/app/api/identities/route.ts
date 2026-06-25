import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { listSendAsAddresses } from "@/lib/db/queries";

export const runtime = "nodejs";

// Addresses the user can send "as" — for the composer's From picker.
export async function GET() {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  return NextResponse.json({ addresses: listSendAsAddresses(account.id) });
}
