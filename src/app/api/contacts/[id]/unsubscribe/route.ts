import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { getContact, getLatestUnsubscribe } from "@/lib/db/queries";
import { parseListUnsubscribe } from "@/lib/mail/inspect";
import { sendUnsubscribeMail } from "@/lib/smtp/send";

export const runtime = "nodejs";

// One-tap unsubscribe from a sender (a "leave channel"). Prefers the mailto form
// of List-Unsubscribe (we send the mail), falling back to an https URL the
// client opens. We deliberately don't auto-POST https URLs without the
// List-Unsubscribe-Post=One-Click signal (not captured), to stay RFC-correct.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const account = gate.account;
  const { id } = await params;
  if (!getContact(account.id, id)) {
    return NextResponse.json({ error: "איש קשר לא נמצא" }, { status: 404 });
  }

  const targets = parseListUnsubscribe(getLatestUnsubscribe(account.id, id));

  if (targets.mailto) {
    try {
      await sendUnsubscribeMail(account, targets.mailto);
      return NextResponse.json({ ok: true, method: "mailto" });
    } catch (err) {
      if (targets.http) {
        return NextResponse.json({ ok: true, method: "http", url: targets.http });
      }
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json(
        { error: `שליחת בקשת ההסרה נכשלה: ${msg}` },
        { status: 502 },
      );
    }
  }

  if (targets.http) {
    return NextResponse.json({ ok: true, method: "http", url: targets.http });
  }

  return NextResponse.json(
    { error: "לא נמצאה דרך להסרת הרשמה עבור שולח זה" },
    { status: 404 },
  );
}
