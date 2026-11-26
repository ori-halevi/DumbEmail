import { NextResponse } from "next/server";
import type { ImapFlow } from "imapflow";
import { closeMailbox, openNativeMailbox } from "@/lib/native/mail-session";
import { summarizeMail } from "@/lib/native/new-mail";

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
//
// An expired deadline answers 200 with no messages rather than 204, and carries
// the mailbox's ceiling with it. That is what keeps the shell's watermark
// current THROUGHOUT a long watch, so when this path's budget runs out and
// [../check-mail] takes over, the two agree on where to carry on from. 204 now
// means only one thing: there is nothing to watch at all.
//
// This is the FAST path, and it has a budget: Android grants a dataSync
// foreground service six hours per day in the background, after which nothing
// holds this poll open. [../check-mail] is the catch-up that covers the rest.

/** Below this, the connection setup costs more than the wait is worth. */
const MIN_WAIT_MS = 5_000;
/** The IMAP spec wants IDLE re-issued well inside 29 minutes; imapflow handles
 *  that internally, but a request held longer than this is more likely to be
 *  killed by something in between than to be answered. */
const MAX_WAIT_MS = 9 * 60_000;
const DEFAULT_WAIT_MS = 4 * 60_000;

export async function GET(req: Request) {
  const opened = await openNativeMailbox(req);
  if (!opened.ok) return opened.res;
  const { email, client } = opened;

  const waitMs = Math.min(
    MAX_WAIT_MS,
    Math.max(
      MIN_WAIT_MS,
      Number(new URL(req.url).searchParams.get("wait")) || DEFAULT_WAIT_MS,
    ),
  );

  try {
    // mailboxOpen, NOT getMailboxLock: imapflow only enters IDLE when no lock is
    // held, so holding one would block the very thing this route exists to do.
    // We own this connection exclusively, so there is nothing to lock against.
    const mailbox = await client.mailboxOpen("INBOX");
    const startCount = mailbox.exists ?? 0;

    const arrived = await waitForExists(client, startCount, waitMs, req.signal);
    if (arrived == null) {
      // Nothing happened before the deadline. Not an error, and not empty
      // either: the ceiling goes back so the shell's watermark stays current
      // while this path is the one watching. Nothing arrived, so uidNext is
      // still what mailboxOpen reported.
      return NextResponse.json({
        email,
        count: 0,
        highestUid: (mailbox.uidNext ?? 1) - 1,
        messages: [],
      });
    }

    const messages = await summarizeMail(client, `${startCount + 1}:*`);
    return NextResponse.json({
      email,
      count: arrived - startCount,
      highestUid: Math.max(...messages.map((m) => m.uid ?? 0), 0),
      messages,
    });
  } catch (e) {
    return NextResponse.json(
      { error: "idle failed", detail: (e as Error).message },
      { status: 503 },
    );
  } finally {
    await closeMailbox(client);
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
  client: ImapFlow,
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
