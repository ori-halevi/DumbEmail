import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getContact, getThread, getThreadMessages } from "@/lib/db/queries";
import { openThread } from "@/lib/imap/sync";
import { contactDTO, messageDTO, threadDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";
export const maxDuration = 120;

// Messages of one thread. Pass ?bodies=1 to open the thread: lazily download
// missing bodies from IMAP and mark it read (used when the user opens the chat).
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  const thread = getThread(account.id, id);
  if (!thread) return NextResponse.json({ error: "שרשור לא נמצא" }, { status: 404 });

  const withBodies = new URL(req.url).searchParams.get("bodies") === "1";
  let bodiesError = false;
  if (withBodies) {
    const res = await openThread(account, id);
    bodiesError = res.bodiesError;
  }

  // Re-read after openThread so the response reflects fetched bodies + read state.
  const fresh = getThread(account.id, id) ?? thread;
  const contact = getContact(account.id, fresh.contact_id);
  const messages = getThreadMessages(account.id, id).map(messageDTO);
  return NextResponse.json({
    thread: threadDTO(fresh),
    contact: contact ? contactDTO(contact) : null,
    messages,
    bodiesError,
  });
}
