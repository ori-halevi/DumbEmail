import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { getMessage, setMessageRsvp } from "@/lib/db/queries";
import { buildReplyIcs, icsStamp, type ParsedIcs } from "@/lib/mail/ical";
import { sendCalendarReply } from "@/lib/smtp/send";

export const runtime = "nodejs";

const STATUS = {
  accepted: "ACCEPTED",
  declined: "DECLINED",
  tentative: "TENTATIVE",
} as const;
const PREFIX = { ACCEPTED: "Accepted", DECLINED: "Declined", TENTATIVE: "Tentative" };

const schema = z.object({ status: z.enum(["accepted", "declined", "tentative"]) });

// RSVP to a meeting invite: build a METHOD:REPLY iCalendar and mail it to the
// organizer, then record our response on the message.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "סטטוס לא תקין" }, { status: 400 });
  }

  const msg = getMessage(account.id, id);
  if (!msg || !msg.calendar_json) {
    return NextResponse.json({ error: "לא נמצאה הזמנה" }, { status: 404 });
  }

  let cal: ParsedIcs;
  try {
    cal = JSON.parse(msg.calendar_json) as ParsedIcs;
  } catch {
    return NextResponse.json({ error: "הזמנה לא תקינה" }, { status: 400 });
  }
  if (!cal.event?.organizer) {
    return NextResponse.json({ error: "לא ניתן להשיב להזמנה זו" }, { status: 400 });
  }

  const partstat = STATUS[parsed.data.status];
  const ics = buildReplyIcs(cal.event, account.email, partstat, icsStamp(new Date()));
  const subject = `${PREFIX[partstat]}: ${cal.event.summary ?? "(meeting)"}`;

  try {
    await sendCalendarReply(account, { to: cal.event.organizer, subject, ics });
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `שליחת התשובה נכשלה: ${m}` }, { status: 502 });
  }

  setMessageRsvp(account.id, id, partstat);
  return NextResponse.json({ ok: true, status: partstat });
}
