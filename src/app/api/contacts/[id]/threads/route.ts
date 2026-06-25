import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getContact, listThreadsByContact } from "@/lib/db/queries";
import { contactDTO, threadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// All threads for a contact (a contact's "chat list").
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  const contact = getContact(account.id, id);
  if (!contact) return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });
  const threads = listThreadsByContact(account.id, id).map(threadDTO);
  return NextResponse.json({ contact: contactDTO(contact), threads });
}
