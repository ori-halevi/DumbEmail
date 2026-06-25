import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { listContacts } from "@/lib/db/queries";
import { contactDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// All contacts load at once (per the product spec); supports an optional search.
export async function GET(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const search = new URL(req.url).searchParams.get("q") ?? undefined;
  const contacts = listContacts(account.id, search).map(contactDTO);
  return NextResponse.json({ contacts });
}
