import { NextResponse } from "next/server";
import { getRuntimeCreds, shellTokenValid } from "@/lib/native/runtime-creds";
import { getAccountByEmail } from "@/lib/db/queries";
import { accountForRequest } from "@/lib/imap/relay-creds";
import { connectForAccount } from "@/lib/imap/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Wait for new mail, and answer when there is some.
//
// This is a LONG POLL, held open by the Android shell's foreground service. The
// shell asks "tell me when something arrives", this holds an IMAP connection in
// IDLE until the server says so, and the answer is what becomes a notification.
//
// Long-polling rather than the shell polling on a timer because IDLE is the
// only way to hear about mail the moment it lands, and because a held
// connection costs far less battery than waking up to ask.
//
// It is NOT a subscription: one answer per request, and the caller asks again.
// That keeps all the state on one side — if the connection dies, the next
// request simply builds a new one.

/** Below this, the connection setup costs more than the wait is worth. */
const MIN_WAIT_MS = 5_000;
/** The IMAP spec wants IDLE re-issued well inside 29 minutes; imapflow handles
 *  that internally, but a request held longer than this is more likely to be
 *  killed by something in between than to be answered. */
const MAX_WAIT_MS = 9 * 60_000;
const DEFAULT_WAIT_MS = 4 * 60_000;

type NewMail = {
  uid?: number;
  from?: string;
  fromName?: string;
  subject?: string;
  date?: string;
};

export async function GET(req: Request) {
  if (!shellTokenValid(req)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const url = new URL(req.url);
  const creds = getRuntimeCreds();
  const requested = url.searchParams.get("email")?.toLowerCase();
  const email = requested ?? Object.keys(creds)[0];
  // 204 rather than an error: "nothing to watch" is a normal state (signed out,
  // or credentials not handed over yet) and the caller should back off, not
  // treat it as a fault.
  if (!email || !creds[email]) return new Response(null, { status: 204 });

  const row = getAccountByEmail(email);
  if (!row) return new Response(null, { status: 204 });

  const waitMs = Math.min(
    MAX_WAIT_MS,
    Math.max(MIN_WAIT_MS, Number(url.searchParams.get("wait")) || DEFAULT_WAIT_MS),
  );

  let account;
  try {
    account = accountForRequest(row, creds);
  } catch {
    return new Response(null, { status: 204 });
  }

  let client;
  try {
    client = await connectForAccount(account);
  } catch (e) {
    // Auth failures and network trouble look the same to the caller on purpose:
    // it should back off either way, and the message would end up in a log.
    return NextResponse.json(
      { error: "connect failed", detail: (e as Error).message },
      { status: 503 },
    );
  }

  try {
    // mailboxOpen, NOT getMailboxLock: imapflow only enters IDLE when no lock is
    // held, so holding one would block the very thing this route exists to do.
    // We own this connection exclusively, so there is nothing to lock against.
    const mailbox = await client.mailboxOpen("INBOX");
    const startCount = mailbox.exists ?? 0;

    const arrived = await waitForExists(client, startCount, waitMs, req.signal);
    if (arrived == null) {
      // Nothing happened before the deadline. An empty answer, not an error —
      // the shell asks again.
      return new Response(null, { status: 204 });
    }

    const messages = await summarize(client, startCount + 1);
    return NextResponse.json({ email, count: arrived - startCount, messages });
  } catch (e) {
    return NextResponse.json(
      { error: "idle failed", detail: (e as Error).message },
      { status: 503 },
    );
  } finally {
    // Always hang up: a leaked connection would sit in the provider's
    // per-account limit until it timed out, and Gmail's limit is small.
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
}

/**
 * Resolve with the new message count when the mailbox grows, or null on
 * timeout, abort, or the connection dropping.
 *
 * Null for all three because the caller does the same thing in every case: ask
 * again. Distinguishing them here would only move the decision somewhere that
 * knows less about it.
 */
function waitForExists(
  client: Awaited<ReturnType<typeof connectForAccount>>,
  startCount: number,
  waitMs: number,
  signal: AbortSignal | undefined,
): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onExists = (data: { count?: number }) => {
      const count = data?.count ?? 0;
      // Only growth counts. An `exists` can also fire after an expunge, and
      // waking the user for a message they just deleted elsewhere is worse than
      // missing it.
      if (count > startCount) finish(count);
    };
    const onClose = () => finish(null);
    const onError = () => finish(null);
    const onAbort = () => finish(null);

    const timer = setTimeout(() => finish(null), waitMs);

    function cleanup() {
      clearTimeout(timer);
      client.off("exists", onExists);
      client.off("close", onClose);
      client.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    }

    client.on("exists", onExists);
    client.on("close", onClose);
    client.on("error", onError);
    if (signal) {
      if (signal.aborted) return finish(null);
      signal.addEventListener("abort", onAbort);
    }
  });
}

/** Envelopes only — enough for a notification, and nothing that would put a
 *  message body somewhere it does not belong. */
async function summarize(
  client: Awaited<ReturnType<typeof connectForAccount>>,
  fromSeq: number,
): Promise<NewMail[]> {
  const out: NewMail[] = [];
  try {
    for await (const msg of client.fetch(`${fromSeq}:*`, { envelope: true, uid: true })) {
      const from = msg.envelope?.from?.[0];
      out.push({
        uid: msg.uid,
        from: from?.address,
        fromName: from?.name,
        subject: msg.envelope?.subject,
        date: msg.envelope?.date?.toISOString(),
      });
      // A burst of mail should still be one or two notifications, not fifty.
      if (out.length >= 10) break;
    }
  } catch {
    /* the connection may have dropped mid-fetch; the count alone is still useful */
  }
  return out;
}
