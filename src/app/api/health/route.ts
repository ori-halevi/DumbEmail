import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness/readiness probe for the Docker healthcheck + tunnel sanity check.
// Confirms the process is up AND the SQLite cache is openable. No auth (it leaks
// nothing) so an uptime monitor can hit it.
export async function GET() {
  try {
    db.prepare("SELECT 1").get();
    return NextResponse.json({ status: "ok" });
  } catch {
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
