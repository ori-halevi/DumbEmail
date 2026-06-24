import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { forwardMessages } from "@/lib/smtp/send";

export const runtime = "nodejs";
export const maxDuration = 60;

const recipient = z.object({
  address: z.string().min(1),
  name: z.string().nullable().optional(),
});

const schema = z
  .object({
    messageIds: z.array(z.string().min(1)).min(1, "בחר הודעה להעברה"),
    // One target: an existing thread, an existing contact, or raw recipients.
    threadId: z.string().optional(),
    contactId: z.string().optional(),
    to: z.array(recipient).optional(),
    mode: z.enum(["inline", "plain", "eml"]),
    fromAddress: z.string().optional(),
  })
  .refine((d) => d.threadId || d.contactId || (d.to && d.to.length > 0), {
    message: "בחר יעד להעברה",
  });

// Forward existing messages to another contact/conversation — see forwardMessages
// for the email-native modes (inline Fwd / content-only / .eml attachment).
export async function POST(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "קלט לא תקין" }, { status: 400 });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }

  try {
    const { threadId, contactId } = await forwardMessages(account, {
      messageIds: parsed.data.messageIds,
      threadId: parsed.data.threadId,
      contactId: parsed.data.contactId,
      to: parsed.data.to?.map((r) => ({ address: r.address, name: r.name ?? null })),
      mode: parsed.data.mode,
      fromAddress: parsed.data.fromAddress,
    });
    return NextResponse.json({ ok: true, threadId, contactId });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `ההעברה נכשלה: ${msg}` }, { status: 502 });
  }
}
