import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import {
  getThread,
  setThreadCustomName,
  setThreadMuted,
  setThreadArchived,
} from "@/lib/db/queries";

export const runtime = "nodejs";

// Patch a conversation/group's local state — all local, nothing is sent to
// anyone: the user-chosen alias (a display name shown in place of the real
// subject, which is never touched; "" or null clears it), mute (silence
// notifications) and archive (hide from the list). Kept separate from the
// thread's mail data so a re-sync never clobbers it.
const schema = z.object({
  customName: z.string().max(120).nullable().optional(),
  muted: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  const { id } = await params;
  if (!getThread(account.id, id)) {
    return NextResponse.json({ error: "שרשור לא נמצא" }, { status: 404 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }

  if (parsed.data.customName !== undefined) {
    setThreadCustomName(account.id, id, parsed.data.customName);
  }
  if (parsed.data.muted !== undefined) {
    setThreadMuted(account.id, id, parsed.data.muted);
  }
  if (parsed.data.archived !== undefined) {
    setThreadArchived(account.id, id, parsed.data.archived);
  }
  return NextResponse.json({ ok: true });
}
