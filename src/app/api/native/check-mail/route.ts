import { NextResponse } from "next/server";
import { closeMailbox, openNativeMailbox } from "@/lib/native/mail-session";
import { summarizeMail } from "@/lib/native/new-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One look at the mailbox: "anything unread above this UID?"
//
// WHY THIS EXISTS ALONGSIDE THE LONG POLL. [../wait-for-mail] hears about mail
// the instant it lands, but only while a dataSync foreground service is allowed
// to hold it open — six hours per day on Android 15+, and nothing at all once
// that is spent. So instant mail is a fast path with a budget, and this is the
// catch-up underneath it: a periodic worker calls it, and it reports what
// arrived while nobody was listening.
//
// WHERE THE WATERMARK LIVES: in the SHELL (SharedPreferences), not here. It
// arrives as `?since=` and goes back as `highestUid`. That is deliberate — the
// server keeps no per-account state on disk (its DB has no mail tables at all),
// and the same rule that keeps mail off the server keeps this cursor off it too.
// It also makes the two paths share one watermark, so the service and the worker
// cannot report the same message twice.
//
// UNREAD ONLY. Mail the user already read on their laptop is not news. The
// watermark still advances past it, so a read message is skipped once, not
// forever re-examined.

export async function GET(req: Request) {
  const opened = await openNativeMailbox(req);
  if (!opened.ok) return opened.res;
  const { email, client } = opened;

  const since = Math.max(0, Number(new URL(req.url).searchParams.get("since")) || 0);

  try {
    const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
    // uidNext is "the UID the next message will get", so one less is the ceiling
    // of what exists now. Taken from the mailbox rather than from the messages we
    // report, so the watermark advances past mail we deliberately skip (already
    // read) instead of looking at it again on every run.
    const highestUid = Math.max(since, (mailbox.uidNext ?? 1) - 1);

    // First run after an install, or after a sign-out: there is no watermark, so
    // there is no way to tell new mail from the whole mailbox. Record where we
    // are and report nothing — the alternative is ten notifications for mail the
    // user read last week.
    if (since === 0) return NextResponse.json({ email, highestUid, messages: [] });

    const uids = await client.search({ uid: `${since + 1}:*`, seen: false }, { uid: true });
    // `N:*` is defined to return the last message even when its UID is below N,
    // so the range alone is not a filter — one already-notified message would
    // come back on every run without this.
    const fresh = (uids || []).filter((u) => u > since);
    if (fresh.length === 0) return NextResponse.json({ email, highestUid, messages: [] });

    const messages = await summarizeMail(client, fresh.join(","), { uid: true });
    return NextResponse.json({ email, highestUid, messages });
  } catch (e) {
    return NextResponse.json(
      { error: "check failed", detail: (e as Error).message },
      { status: 503 },
    );
  } finally {
    await closeMailbox(client);
  }
}
