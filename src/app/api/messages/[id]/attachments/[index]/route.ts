import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getAttachment, getMessage } from "@/lib/db/queries";

export const runtime = "nodejs";

// Serve one attachment part from the cache. ?inline=1 renders it in place (used
// by cid: inline images); otherwise it downloads as a file.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; index: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;

  const { id, index } = await params;
  // Confirm the message belongs to this account before exposing its parts.
  if (!getMessage(account.id, id)) {
    return NextResponse.json({ error: "הודעה לא נמצאה" }, { status: 404 });
  }

  const idx = Number(index);
  const att = Number.isInteger(idx) ? getAttachment(account.id, id, idx) : undefined;
  if (!att || !att.data) {
    return NextResponse.json({ error: "הקובץ לא נמצא" }, { status: 404 });
  }

  const inline = new URL(req.url).searchParams.get("inline") === "1";
  const filename = att.filename?.trim() || "attachment";
  const body = new Uint8Array(att.data);

  return new Response(body, {
    headers: {
      "Content-Type": att.content_type || "application/octet-stream",
      "Content-Length": String(body.byteLength),
      "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", filename),
      // Cached parts are immutable for a given message+index.
      "Cache-Control": "private, max-age=86400",
    },
  });
}

/** Build a Content-Disposition that survives non-ASCII (Hebrew) filenames. */
function contentDisposition(type: "inline" | "attachment", filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
