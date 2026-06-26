import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getAccountFootprint } from "@/lib/db/queries";

export const runtime = "nodejs";

// How few bytes the server holds for this account AT REST — the reassurance number
// on the clean start screen ("we keep almost nothing about you"). In zero-state the
// real mail lives in the browser; this is just the durable login row + the user's
// own public avatar. The client pairs it with navigator.storage / its OPFS DB size.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  return NextResponse.json({ bytes: getAccountFootprint(account) });
}
