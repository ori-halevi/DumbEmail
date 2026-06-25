import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { searchMessages } from "@/lib/db/queries";
import { makeSnippet } from "@/lib/utils";
import type { SearchResultDTO } from "@/lib/api/dto";

export const runtime = "nodejs";

// Search messages across the mailbox (subject/body/snippet/sender).
export async function GET(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ results: [] });

  const results: SearchResultDTO[] = searchMessages(account.id, q).map((m) => ({
    messageId: m.id,
    threadId: m.thread_id,
    contactId: m.contact_id,
    subject: m.subject,
    // Prefer the stored snippet; fall back to a trimmed body slice.
    snippet: m.snippet || makeSnippet(m.body_text) || null,
    fromName: m.from_name,
    fromEmail: m.from_email,
    date: m.date,
    direction: m.direction,
  }));
  return NextResponse.json({ results });
}
