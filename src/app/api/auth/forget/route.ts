import { NextResponse } from "next/server";
import {
  clearSession,
  getSessionAccount,
  removeAccountFromSession,
} from "@/lib/auth/session";
import { deleteAccount, deleteAvatarFor } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

// "Right to be forgotten" — permanently erase the active account and EVERY trace
// of it from the server. Deleting the account row cascades (ON DELETE CASCADE) to
// all of its cached data: contacts, threads, messages, attachments, drafts, the
// app-local pin/mute/alias state and the IMAP sync cursors. We also drop the
// user's own row from the (otherwise shared, public) avatar cache.
//
// This goes far beyond logout, which only tears down the session cookie. It is
// irreversible. The user's REAL mailbox at their email provider is untouched —
// we only ever held a cache of it. Other accounts still logged in on this device
// (if any) survive and the session falls back to one of them; otherwise the
// cookie is cleared and the user is fully signed out.
export async function POST() {
  const current = await getSessionAccount();
  if (!current) {
    await clearSession();
    return NextResponse.json({ ok: true, active: null, email: null });
  }

  const email = current.email;
  deleteAccount(current.id);
  deleteAvatarFor(email);

  const next = await removeAccountFromSession(current.id);
  return NextResponse.json({
    ok: true,
    active: next ? accountDTO(next) : null,
    email,
  });
}
