import { NextResponse } from "next/server";
import type { ImapFlow } from "imapflow";
import { closeMailbox, openNativeMailbox } from "@/lib/native/mail-session";
import { collectNewMail, type NewMailBatch } from "@/lib/native/new-mail";
import { dropMuted, loadMutedKeys } from "@/lib/state-sync/muted";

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
//
// THE TRUTH IS THE WATERMARK, NOT THE IDLE EVENT. The shell sends `?since=`,
// the same UID cursor [../check-mail] uses, and the answer is always "everything
// unread above it" (see collectNewMail). The IDLE notification is only a
// doorbell: it says look now, it does not say what arrived. That distinction is
// what makes the gaps safe — the seconds between one answer and the next
// request, a back-off after an error, mail archived on another device — because
// each of them is covered by the next search rather than having to be noticed
// as it happened.
//
// This is the FAST path, and it has a budget: Android grants a dataSync
// foreground service six hours per day in the background, after which nothing
// holds this poll open. [../check-mail] runs the same query on a timer and
// covers the rest.

/** Below this, the connection setup costs more than the wait is worth. */
const MIN_WAIT_MS = 5_000;
/** The IMAP spec wants IDLE re-issued well inside 29 minutes; imapflow handles
 *  that internally, but a request held longer than this is more likely to be
 *  killed by something in between than to be answered. */
const MAX_WAIT_MS = 9 * 60_000;
const DEFAULT_WAIT_MS = 4 * 60_000;

/** Why the wait stopped. The shell needs this to decide whether to ask again at
 *  once or to back off. */
type Ended = "arrived" | "deadline" | "dropped";

const NOTHING: NewMailBatch = { messages: [], skipped: 0, highestUid: 0, uidValidity: "" };

export async function GET(req: Request) {
  const opened = await openNativeMailbox(req);
  if (!opened.ok) return opened.res;
  const { email, client } = opened;

  const params = new URL(req.url).searchParams;
  const since = Math.max(0, Number(params.get("since")) || 0);
  const waitMs = Math.min(
    MAX_WAIT_MS,
    Math.max(MIN_WAIT_MS, Number(params.get("wait")) || DEFAULT_WAIT_MS),
  );

  try {
    // mailboxOpen, NOT getMailboxLock: imapflow only enters IDLE when no lock is
    // held, so holding one would block the very thing this route exists to do.
    // We own this connection exclusively, so there is nothing to lock against.
    // The muted list FIRST, before INBOX is selected. Reading it means opening a
    // different mailbox, and doing that after entering IDLE would end the IDLE —
    // the very thing this route exists to hold. Cached, so this is usually free.
    const muted = await loadMutedKeys(client, email);

    const mailbox = await client.mailboxOpen("INBOX");

    // Arm the doorbell BEFORE looking, or mail landing between the look and the
    // listener would wait out the whole deadline for no reason.
    const bell = ringOnChange(client, waitMs, req.signal);

    // Look first. Anything already above the watermark arrived while nobody was
    // holding a connection — the ordinary case after a back-off, a restart, or
    // simply the second or two between one answer and the next request.
    let batch = withoutMuted(await collectNewMail(client, since, mailbox), muted);
    if (batch.messages.length > 0) {
      bell.cancel();
      return answer(email, batch, "arrived");
    }

    const ended = await bell.promise;
    if (ended === "dropped") {
      // The connection died rather than the deadline passing. Answering 200
      // without saying so is what turned a dropped socket into a login storm:
      // the shell saw an ordinary empty answer, asked again immediately, and the
      // cycle ran as fast as TCP allowed. Nothing is recorded either — a
      // highestUid of 0 is ignored by the shell's watermark.
      return answer(email, NOTHING, "dropped");
    }

    batch = withoutMuted(await collectNewMail(client, since, client.mailbox || undefined), muted);
    return answer(email, batch, ended);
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
 * Drop what the user muted, and keep the watermark where it was.
 *
 * The cursor still advances past muted mail: the user asked not to be told, not
 * to be told later. Leaving it behind the message would mean re-finding and
 * re-dropping it on every single poll, for ever.
 */
function withoutMuted(batch: NewMailBatch, muted: ReadonlySet<string>): NewMailBatch {
  const messages = dropMuted(muted, batch.messages);
  if (messages.length === batch.messages.length) return batch;
  // `skipped` is the "and N more" count for mail the CAP left out. Muted mail
  // must not be counted there — announcing "and 12 more" for a conversation the
  // user silenced would defeat the silencing.
  return { ...batch, messages };
}

function answer(email: string, batch: NewMailBatch, ended: Ended) {
  return NextResponse.json({
    email,
    ended,
    count: batch.messages.length,
    skipped: batch.skipped,
    uidValidity: batch.uidValidity,
    highestUid: batch.highestUid,
    messages: batch.messages,
  });
}

/**
 * The doorbell: resolve when the mailbox changes, the deadline passes, or the
 * connection goes away.
 *
 * It deliberately does NOT compare counts. It used to — "resolve only if
 * `exists` is greater than it was when we opened" — and that silently stopped
 * working the moment the mailbox got shorter, because five messages archived on
 * a laptop meant the next five arrivals never climbed back above the old mark.
 * What arrived is a question for the UID search; this only reports that
 * something happened.
 */
function ringOnChange(
  client: ImapFlow,
  waitMs: number,
  signal: AbortSignal | undefined,
): { promise: Promise<Exclude<Ended, never>>; cancel: () => void } {
  let settle: (e: Ended) => void = () => {};
  const promise = new Promise<Ended>((resolve) => {
    settle = resolve;
  });

  let settled = false;
  const finish = (value: Ended) => {
    if (settled) return;
    settled = true;
    cleanup();
    settle(value);
  };

  const onExists = () => finish("arrived");
  // A dropped connection and an aborted request are the same thing here: the
  // answer is worthless, and the shell must not read it as an empty mailbox.
  const onGone = () => finish("dropped");
  const timer = setTimeout(() => finish("deadline"), waitMs);

  function cleanup() {
    clearTimeout(timer);
    client.off("exists", onExists);
    client.off("close", onGone);
    client.off("error", onGone);
    signal?.removeEventListener("abort", onGone);
  }

  client.on("exists", onExists);
  client.on("close", onGone);
  // Removing this in cleanup() is safe only because mail-session attaches its
  // own durable 'error' listener: an emitter left with none would THROW out of
  // the event loop and, inside the APK, take the whole server down with it.
  client.on("error", onGone);
  if (signal) {
    if (signal.aborted) finish("dropped");
    else signal.addEventListener("abort", onGone);
  }

  return { promise, cancel: () => finish("deadline") };
}
