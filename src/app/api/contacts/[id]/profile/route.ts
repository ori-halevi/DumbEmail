import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getContact, listGroupsInCommon, listContactLinks } from "@/lib/db/queries";
import { groupThreadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// Aggregated "classic contact info": groups in common + shared links (newest
// first). Media is fetched separately via the media endpoint.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const { id } = await params;
  const contact = getContact(account.id, id);
  if (!contact) return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });

  const groups = listGroupsInCommon(account.id, contact.email).map(groupThreadDTO);
  const links = listContactLinks(account.id, id);
  return NextResponse.json({ groups, links });
}
