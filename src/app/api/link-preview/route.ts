import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { fetchLinkPreview } from "@/lib/mail/linkpreview";

export const runtime = "nodejs";

// Unfurl a single URL into a preview card. Session-gated so it can't be used as
// an open proxy. Returns { preview: null } when there's nothing worth showing.
export async function GET(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const url = new URL(req.url).searchParams.get("url");
  if (!url) return NextResponse.json({ preview: null });
  return NextResponse.json({ preview: await fetchLinkPreview(url) });
}
