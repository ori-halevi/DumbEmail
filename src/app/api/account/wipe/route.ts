import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { wipeAccountData, saveAccountPrefs, deleteAvatarFor } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// "Fresh start" — clear ALL of the active account's data from the server (cached
// mail, the app-local pin/mute/alias state, drafts, IMAP cursors, the delete-for-me
// tombstones) and RESET its preferences to defaults — WITHOUT logging out. Unlike
// /api/auth/forget this keeps the account row, so the session, the approval status,
// and the browser-held credentials all survive: the user stays connected and the
// app simply re-syncs into an empty store. The real mailbox is untouched (we only
// ever held a cache). The browser's own OPFS store + snapshots are wiped client-side.
export async function POST() {
  const current = await getSessionAccount();
  if (!current) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  wipeAccountData(current.id);
  saveAccountPrefs(current.id, {}); // back to defaults
  deleteAvatarFor(current.email); // drop the user's own avatar-cache row
  return NextResponse.json({ ok: true, account: accountDTO(current) });
}
