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
import { assertProviderAvailable, recordConnect } from "../imap/provider-health";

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

  // THE WATCHER MUST BE VISIBLE TO THE CIRCUIT BREAKER, BOTH WAYS.
  //
  // Everything else reaches IMAP through `withPooledClient`, which is the only
  // place that consults and feeds the provider breaker. This path connects
  // directly — it needs an exclusive connection it can hold in IDLE for minutes,
  // which a shared pool must not give out — and so it was invisible to the
  // breaker in both directions: its logins were never counted, and it was never
  // refused.
  //
  // That is the worst possible combination during a throttle. The breaker would
  // correctly stop the foreground app from hammering Gmail, while this path kept
  // logging in every few minutes per mailbox, feeding the very penalty the
  // breaker was waiting out. Honouring it here costs nothing and closes the loop.
  try {
    assertProviderAvailable(account.imap_host);
  } catch (e) {
    return {
      ok: false,
      res: NextResponse.json(
        { error: "provider in back-off", detail: (e as Error).message },
        { status: 503 },
      ),
    };
  }

  const startedAt = Date.now();
  try {
    const client = await connectForAccount(account);
    recordConnect(account.imap_host, Date.now() - startedAt, true);
    // A DURABLE error listener, for the whole life of this client.
    //
    // imapflow emits 'error' for any socket failure AFTER connect resolves. An
    // EventEmitter 'error' with no listener does not reject a promise — it
    // THROWS, out of an event-loop callback, where nothing can catch it. On a
    // hosted server the container restarts; inside the APK the in-app server is
    // the app, and NodeRuntime has already latched "started", so it never comes
    // back: the UI stays up and every single action fails until the user
    // force-stops.
    //
    // The route may add and remove its own listener (wait-for-mail does, to
    // learn that its IDLE died). This one is never removed, so there is always
    // at least one — which is the whole requirement.
    client.on("error", (e: unknown) => {
      console.error(`[native-mail] ${email}: ${(e as Error)?.message ?? e}`);
    });
    return { ok: true, email, client };
  } catch (e) {
    recordConnect(account.imap_host, Date.now() - startedAt, false);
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
