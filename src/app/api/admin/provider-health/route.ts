import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { isActiveAdmin } from "@/lib/auth/admin";
import {
  providerSnapshots,
  recentProviderEvents,
  overallProviderStatus,
} from "@/lib/imap/provider-health";

export const runtime = "nodejs";

// Live outbound-IMAP provider health for the admin board: per-provider circuit-breaker
// state (healthy / warning / throttled), connect-latency counters, recent slow/failed
// connects and breaker trips. All in-memory + per-process (zero-state: nothing about
// the user's mail, nothing persisted). Admin-only (ADMIN_EMAILS).
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isActiveAdmin(account))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  return NextResponse.json({
    status: overallProviderStatus(),
    providers: providerSnapshots(),
    events: recentProviderEvents(),
  });
}
