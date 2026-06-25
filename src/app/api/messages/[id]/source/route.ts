import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getMessage } from "@/lib/db/queries";
import { sanitizeEmailHtml } from "@/lib/mail/html";

export const runtime = "nodejs";

// The faithful "show original" body: the full original HTML (no quote trimming),
// sanitized in fidelity mode so the designer's layout survives. The client drops
// this into a sandboxed iframe on a white page. Remote images stay held back
// (data-blocked-src) for privacy; the client reveals them per the user's choice.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id } = await params;
  const row = getMessage(account.id, id);
  if (!row) return NextResponse.json({ error: "הודעה לא נמצאה" }, { status: 404 });
  if (!row.body_html || !row.body_html.trim()) {
    return NextResponse.json({ error: "אין גרסת HTML להודעה זו" }, { status: 404 });
  }

  // Map cid: inline images to their part-download URL (same as the chat render).
  let metas: { contentId?: string | null; index: number }[] = [];
  try {
    metas = JSON.parse(row.attachments_json ?? "[]");
  } catch {
    metas = [];
  }
  const resolveCid = (cid: string): string | null => {
    const hit = metas.find(
      (a) => a.contentId && a.contentId.toLowerCase() === cid.toLowerCase(),
    );
    return hit ? `/api/messages/${row.id}/attachments/${hit.index}?inline=1` : null;
  };

  const html = sanitizeEmailHtml(row.body_html, {
    resolveCid,
    blockRemoteImages: true,
    fidelity: true,
  });
  return NextResponse.json({ html });
}
