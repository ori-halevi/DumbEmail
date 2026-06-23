import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { listFlaggedMessages } from "@/lib/db/queries";

export const runtime = "nodejs";

// The "saved messages" collection — every starred message across the mailbox.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const saved = listFlaggedMessages(account.id).map((r) => ({
    messageId: r.id,
    threadId: r.thread_id,
    contactId: r.contact_id,
    subject: r.subject,
    snippet: r.snippet,
    fromName: r.from_name,
    fromEmail: r.from_email,
    date: r.date,
    direction: r.direction,
  }));
  return NextResponse.json({ saved });
}
