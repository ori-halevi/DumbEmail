import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { listFlaggedMessages } from "@/lib/db/queries";

export const runtime = "nodejs";

// The "starred messages" collection — every starred (\Flagged) message across the mailbox.
export async function GET() {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const starred = listFlaggedMessages(account.id).map((r) => ({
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
  return NextResponse.json({ starred });
}
