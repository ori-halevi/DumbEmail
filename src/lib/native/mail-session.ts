// Opening a mailbox for BACKGROUND work, where there is no page and no session.
//
// Both native mail routes need the same four steps before they can do anything —
// prove the caller is our own shell, find the account, build credentials out of
// what the shell handed the runtime, connect — and the same careful hang-up
// afterwards. Shared here so the two can never disagree about who is allowed in.
import { NextResponse } from "next/server";
import type { ImapFlow } from "imapflow";
import { getRuntimeCreds, shellTokenValid } from "./runtime-creds";
import { getAccountByEmail } from "../db/queries";
import { accountForRequest } from "../imap/relay-creds";
import { connectForAccount } from "../imap/client";

/** "Nothing to watch" — signed out, or credentials not handed over yet. A normal
 *  state, not a fault: 204 so the caller backs off instead of retrying hard. */
const NOTHING = () => new Response(null, { status: 204 });

export type MailboxOpen =
  | { ok: true; email: string; client: ImapFlow }
  | { ok: false; res: Response };

/**
 * Connect to the mailbox this request is about.
 *
 * `?email=` picks one when several are signed in; without it, the first the
 * shell pushed. On any kind of refusal the caller just returns `res` — the
 * reasons are deliberately not distinguishable from outside, because the only
 * sensible reaction to all of them is the same and the details would end up in
 * a log.
 */
export async function openNativeMailbox(req: Request): Promise<MailboxOpen> {
  if (!shellTokenValid(req)) {
    // The same answer a wrong token gets and the hosted server gives, where
    // these routes do not apply at all.
    return { ok: false, res: NextResponse.json({ error: "not found" }, { status: 404 }) };
  }

  const creds = getRuntimeCreds();
  const requested = new URL(req.url).searchParams.get("email")?.toLowerCase();
  const email = requested ?? Object.keys(creds)[0];
  if (!email || !creds[email]) return { ok: false, res: NOTHING() };

  const row = getAccountByEmail(email);
  if (!row) return { ok: false, res: NOTHING() };

  let account;
  try {
    account = accountForRequest(row, creds);
  } catch {
    return { ok: false, res: NOTHING() };
  }

  try {
    return { ok: true, email, client: await connectForAccount(account) };
  } catch (e) {
    // Auth failure and network trouble look the same on purpose: the caller
    // backs off either way.
    return {
      ok: false,
      res: NextResponse.json(
        { error: "connect failed", detail: (e as Error).message },
        { status: 503 },
      ),
    };
  }
}

/** Always hang up. A leaked connection sits in the provider's per-account limit
 *  until it times out, and Gmail's limit is small. */
export async function closeMailbox(client: ImapFlow): Promise<void> {
  try {
    await client.logout();
  } catch {
    try {
      client.close();
    } catch {
      /* already gone */
    }
  }
}
