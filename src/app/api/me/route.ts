import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ account: null }, { status: 401 });
  return NextResponse.json({ account: accountDTO(account) });
}
