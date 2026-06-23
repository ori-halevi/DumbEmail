import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { listSendAsAddresses } from "@/lib/db/queries";

export const runtime = "nodejs";

// Addresses the user can send "as" — for the composer's From picker.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  return NextResponse.json({ addresses: listSendAsAddresses(account.id) });
}
