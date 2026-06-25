import { NextResponse } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { readFolderMessage } from "@/lib/imap/sync";
import type { FolderMessageBodyDTO } from "@/lib/api/dto";

export const runtime = "nodejs";
export const maxDuration = 60;

// Read one message's full body from a raw folder (Spam / Trash), live from the
// server. Read-only — fetched on demand, never cached into the chat model.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ kind: string; uid: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { kind, uid } = await params;
  if (kind !== "spam" && kind !== "trash") {
    return NextResponse.json({ error: "תיקייה לא ידועה" }, { status: 404 });
  }
  const uidNum = Number(uid);
  if (!Number.isInteger(uidNum) || uidNum <= 0) {
    return NextResponse.json({ error: "מזהה לא תקין" }, { status: 400 });
  }
  try {
    const body = await readFolderMessage(gate.account, kind, uidNum);
    if (!body) return NextResponse.json({ message: null }, { status: 404 });
    const message: FolderMessageBodyDTO = {
      uid: body.uid,
      subject: body.subject,
      fromName: body.fromName,
      fromEmail: body.fromEmail,
      to: body.to,
      date: body.date,
      html: body.html,
      sourceHtml: body.sourceHtml,
      text: body.text,
    };
    return NextResponse.json({ message });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "טעינת ההודעה נכשלה" },
      { status: 502 },
    );
  }
}
