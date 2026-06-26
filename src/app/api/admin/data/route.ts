import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { hasConfiguredAdmins, isActiveAdmin, requireApproval } from "@/lib/auth/admin";
import { getServerInventory } from "@/lib/db/queries";
import type { AdminDataInventoryDTO } from "@/lib/api/dto";

export const runtime = "nodejs";

// The admin "everything the server holds" view: a physical inventory of the
// server database (every table + size), the avatar-cache breakdown, the file's
// page stats, and the operator feature flags. Booleans only — never the secret
// values behind them (keys, passwords). Admin-only.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isActiveAdmin(account))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const inv = getServerInventory();
  const config: { key: string; on: boolean }[] = [
    { key: "admin.data.cfg.requireApproval", on: requireApproval() },
    { key: "admin.data.cfg.adminsConfigured", on: hasConfiguredAdmins() },
    {
      key: "admin.data.cfg.brandfetch",
      on: !!(process.env.BRANDFETCH_CLIENT_ID || process.env.BRANDFETCH_API_KEY),
    },
    {
      key: "admin.data.cfg.insecureTls",
      on: ((process.env.ALLOW_INSECURE_TLS ?? "").trim().toLowerCase() || "0") !== "0",
    },
  ];

  const inventory: AdminDataInventoryDTO = {
    tables: inv.tables,
    avatar: inv.avatar,
    db: inv.db,
    config,
  };
  return NextResponse.json({ inventory });
}
