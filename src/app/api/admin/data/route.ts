import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { isActiveAdmin } from "@/lib/auth/admin";
import { getServerInventory } from "@/lib/db/queries";
import type { AdminDataInventoryDTO } from "@/lib/api/dto";

export const runtime = "nodejs";

// The admin "everything the server holds" view: a live physical inventory of the
// server database — every table (rows / size / columns), the avatar-cache
// breakdown + freshness, and the file's page/WAL stats. Admin-only.
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  if (!isActiveAdmin(account))
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const inv = getServerInventory();
  const inventory: AdminDataInventoryDTO = {
    tables: inv.tables,
    avatar: inv.avatar,
    db: inv.db,
  };
  return NextResponse.json({ inventory });
}
