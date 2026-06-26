import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import { accountRateLimit } from "@/lib/security/route-limit";

export const runtime = "nodejs";

/**
 * SPIKE (throwaway) — zero-state "show original". The faithful fidelity-sanitize
 * is XSS-sensitive, so it stays server-side: the client ships the stored body_html
 * + attachment metadata, the relay sanitizes (no IMAP, stores nothing) and returns
 * the iframe-ready HTML. Inline cid images are emitted in the server attachment-URL
 * form; the client (messageSourceLocalFirst -> rewriteSourceInlineImages) then swaps
 * them to relay-fetched blob URLs, so they render in zero-state.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const limited = accountRateLimit(gate.account.id, "relay-source", { limit: 120, windowMs: 60_000 });
  if (limited) return limited;

  const body = (await req.json().catch(() => ({}))) as {
    messageId?: string;
    bodyHtml?: string | null;
    attachmentsJson?: string | null;
  };
  if (!body.messageId || !body.bodyHtml || !body.bodyHtml.trim()) {
    return NextResponse.json({ error: "אין גרסת HTML להודעה זו" }, { status: 404 });
  }
  // messageId is a deterministic 32-hex stable id (see relay-spike stableId). Reject
  // anything else so it can never be steered into a crafted path when interpolated
  // into the attachment URL below.
  if (!/^[a-f0-9]{32}$/.test(body.messageId)) {
    return NextResponse.json({ error: "מזהה הודעה לא תקין" }, { status: 400 });
  }
  // Bound the HTML before the (CPU-heavy, DOM-walking) sanitizer, matching the
  // 1MB cap the send/forward/compose relays enforce — an unbounded body would let a
  // caller pin a core per request.
  if (body.bodyHtml.length > 1_000_000) {
    return NextResponse.json({ error: "ההודעה גדולה מדי" }, { status: 413 });
  }

  let metas: { contentId?: string | null; index: number }[] = [];
  try {
    metas = JSON.parse(body.attachmentsJson ?? "[]");
  } catch {
    metas = [];
  }
  const resolveCid = (cid: string): string | null => {
    const hit = metas.find(
      (a) => a.contentId && a.contentId.toLowerCase() === cid.toLowerCase(),
    );
    return hit
      ? `/api/messages/${encodeURIComponent(body.messageId!)}/attachments/${hit.index}?inline=1`
      : null;
  };

  const html = sanitizeEmailHtml(body.bodyHtml, {
    resolveCid,
    blockRemoteImages: true,
    fidelity: true,
  });
  return NextResponse.json({ html });
}
