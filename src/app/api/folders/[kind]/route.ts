import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { actOnFolderMessage, listFolderMessages } from "@/lib/imap/sync";
import type { FolderMessageDTO } from "@/lib/api/dto";

export const runtime = "nodejs";
export const maxDuration = 60;

// A live, read-only listing of a raw mail folder (Spam / Trash) straight from the
// server. These aren't conversations, so they're fetched on demand rather than
// cached into the chat model.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ kind: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { kind } = await params;
  if (kind !== "spam" && kind !== "trash") {
    return NextResponse.json({ error: "תיקייה לא ידועה" }, { status: 404 });
  }
  try {
    const { supported, messages } = await listFolderMessages(gate.account, kind);
    const dto: FolderMessageDTO[] = messages.map((m) => ({
      uid: m.uid,
      subject: m.subject,
      fromName: m.fromName,
      fromEmail: m.fromEmail,
      date: m.date,
      seen: m.seen,
      senderType: m.senderType,
    }));
    return NextResponse.json({ supported, messages: dto });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "טעינת התיקייה נכשלה" },
      { status: 502 },
    );
  }
}

// Act on one message in the folder by UID: "inbox" (un-junk / restore into the
// real Inbox) or "delete" (Spam → Trash; Trash → permanent).
const actionSchema = z.object({
  uid: z.number().int().positive(),
  action: z.enum(["inbox", "delete"]),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ kind: string }> },
) {
  const gate = await requireActiveAccount();
  if (gate.error) return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { kind } = await params;
  if (kind !== "spam" && kind !== "trash") {
    return NextResponse.json({ error: "תיקייה לא ידועה" }, { status: 404 });
  }
  const parsed = actionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }
  try {
    await actOnFolderMessage(gate.account, kind, parsed.data.uid, parsed.data.action);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "הפעולה נכשלה" },
      { status: 502 },
    );
  }
}
