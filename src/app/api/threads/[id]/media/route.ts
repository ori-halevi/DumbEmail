import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getThread, listThreadMedia, listThreadLinks } from "@/lib/db/queries";

export const runtime = "nodejs";

// Shared files/images + links of ONE thread (the group profile's media & links
// tabs). Scoped by thread_id, so a group's gallery is exactly its own — never
// mixed with a member's separate 1:1. Only attachments already in the cache show.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getThread(account.id, id)) {
    return NextResponse.json({ error: "שרשור לא נמצא" }, { status: 404 });
  }

  const media = listThreadMedia(account.id, id).map((a) => ({
    messageId: a.message_id,
    index: a.idx,
    filename: a.filename,
    contentType: a.content_type ?? "application/octet-stream",
    size: a.size,
    date: a.date,
    url: `/api/messages/${a.message_id}/attachments/${a.idx}`,
    isImage: (a.content_type ?? "").toLowerCase().startsWith("image/"),
  }));
  const links = listThreadLinks(account.id, id);
  return NextResponse.json({ media, links });
}
