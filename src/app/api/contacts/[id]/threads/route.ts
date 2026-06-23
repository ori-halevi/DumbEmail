import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getContact, listThreadsByContact } from "@/lib/db/queries";
import { contactDTO, threadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// All threads for a contact (a contact's "chat list").
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const { id } = await params;
  const contact = getContact(account.id, id);
  if (!contact) return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });
  const threads = listThreadsByContact(account.id, id).map(threadDTO);
  return NextResponse.json({ contact: contactDTO(contact), threads });
}
