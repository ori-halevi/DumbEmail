import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getContact, listContactMedia } from "@/lib/db/queries";

export const runtime = "nodejs";

// All media/files shared with a contact (the "shared media" gallery). Only
// attachments already downloaded into the cache appear (bodies fetched on open).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getContact(account.id, id)) {
    return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });
  }

  const media = listContactMedia(account.id, id).map((a) => ({
    messageId: a.message_id,
    index: a.idx,
    filename: a.filename,
    contentType: a.content_type ?? "application/octet-stream",
    size: a.size,
    date: a.date,
    url: `/api/messages/${a.message_id}/attachments/${a.idx}`,
    isImage: (a.content_type ?? "").toLowerCase().startsWith("image/"),
  }));
  return NextResponse.json({ media });
}
