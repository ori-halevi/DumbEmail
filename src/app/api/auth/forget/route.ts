import { NextResponse } from "next/server";
import { z } from "zod";
import {
  clearSession,
  getSessionAccount,
  removeAccountFromSession,
  sessionAccountIdByEmail,
} from "@/lib/auth/session";
import { deleteAccount, deleteAvatarFor, getAccountById } from "@/lib/db/queries";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

const schema = z.object({ email: z.string().optional() }).optional();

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
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  const wanted = parsed.success ? parsed.data?.email : undefined;

  // Resolve the account to erase: the explicitly-named one (validated to be in the
  // caller's OWN session, so a request can never delete an account it isn't signed
  // into), or — legacy — whichever account is active.
  let target = null;
  if (wanted) {
    const id = await sessionAccountIdByEmail(wanted);
    target = id ? getAccountById(id) ?? null : null;
  } else {
    target = await getSessionAccount();
  }

  if (!target) {
    // Nothing in this session matches — erase nothing. Only tear the session down
    // if it's genuinely empty; otherwise leave the still-logged-in accounts intact.
    const current = await getSessionAccount();
    if (!current) await clearSession();
    return NextResponse.json({
      ok: true,
      active: current ? accountDTO(current) : null,
      email: wanted?.trim().toLowerCase() ?? null,
    });
  }

  const email = target.email;
  deleteAccount(target.id);
  deleteAvatarFor(email);

  const next = await removeAccountFromSession(target.id);
  return NextResponse.json({
    ok: true,
    active: next ? accountDTO(next) : null,
    email,
  });
}
