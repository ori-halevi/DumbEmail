import { NextResponse } from "next/server";
import { closeMailbox, openNativeMailbox } from "@/lib/native/mail-session";
import { collectNewMail } from "@/lib/native/new-mail";
import { dropMuted, loadMutedKeys } from "@/lib/state-sync/muted";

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
// The two paths now ask the SAME question through the same helper, which is the
// point. Asking it differently is what used to lose mail: the long poll worked
// in sequence-number growth while the watermark counted UIDs, so every gap
// between them was a hole the watermark then paved over.
//
// WHERE THE WATERMARK LIVES: in the SHELL (SharedPreferences), not here. It
// arrives as `?since=` and goes back as `highestUid`. That is deliberate — the
// server keeps no per-account state on disk (its DB has no mail tables at all),
// and the same rule that keeps mail off the server keeps this cursor off it too.

export async function GET(req: Request) {
  const opened = await openNativeMailbox(req);
  if (!opened.ok) return opened.res;
  const { email, client } = opened;

  const since = Math.max(0, Number(new URL(req.url).searchParams.get("since")) || 0);

  try {
    // Before INBOX: reading the muted list selects a different mailbox, and the
    // long poll has to do it in this order (it would otherwise end its own
    // IDLE), so both paths do the same thing for the same reason.
    const muted = await loadMutedKeys(client, email);

    const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
    const batch = await collectNewMail(client, since, mailbox);
    // The watermark still advances past muted mail: the user asked not to be
    // told, not to be told later.
    const messages = dropMuted(muted, batch.messages);
    return NextResponse.json({
      email,
      ended: "checked",
      count: messages.length,
      skipped: batch.skipped,
      uidValidity: batch.uidValidity,
      highestUid: batch.highestUid,
      messages,
    });
  } catch (e) {
    return NextResponse.json(
      { error: "check failed", detail: (e as Error).message },
      { status: 503 },
    );
  } finally {
    await closeMailbox(client);
  }
}
