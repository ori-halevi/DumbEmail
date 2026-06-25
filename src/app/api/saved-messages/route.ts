import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getOrCreateSelfContact } from "@/lib/db/queries";

export const runtime = "nodejs";

// Open (creating on first use) the "Saved Messages" chat with yourself — i.e. the
// contact whose address is your own. Returns its contact id; the client opens its
// topic list (where each note threads as its own topic).
export async function POST() {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { contactId } = getOrCreateSelfContact(account.id, account.email, account.display_name);
  return NextResponse.json({ contactId });
}
