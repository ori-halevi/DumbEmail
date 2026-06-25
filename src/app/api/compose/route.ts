import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { accountRateLimit } from "@/lib/security/route-limit";
import { composeNew } from "@/lib/smtp/send";
import { messageDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";
export const maxDuration = 60;

const recipient = z.object({
  address: z.string().min(1).max(320),
  name: z.string().max(200).nullable().optional(),
});

const schema = z.object({
  to: z.array(recipient).min(1, "בחר לפחות נמען אחד").max(100),
  cc: z.array(recipient).max(100).optional(),
  subject: z.string().max(1000).optional(),
  body: z.string().min(1, "ההודעה ריקה").max(100_000, "ההודעה ארוכה מדי"),
  bodyHtml: z.string().max(1_000_000).nullable().optional(),
  fromAddress: z.string().max(320).optional(),
});

// Open a new conversation: create a contact + thread and send the first email.
// One recipient → a 1:1 chat; two or more → a group. Returns the new ids so the
// client can navigate straight into the freshly created chat.
export async function POST(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  const limited = accountRateLimit(account.id, "compose", { limit: 20, windowMs: 60_000 });
  if (limited) return limited;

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
    const { row, threadId, contactId } = await composeNew(account, {
      to: parsed.data.to.map((r) => ({ address: r.address, name: r.name ?? null })),
      cc: parsed.data.cc?.map((r) => ({ address: r.address, name: r.name ?? null })),
      subject: parsed.data.subject ?? "",
      body: parsed.data.body,
      bodyHtml: parsed.data.bodyHtml ?? null,
      fromAddress: parsed.data.fromAddress,
    });
    return NextResponse.json({ ok: true, threadId, contactId, message: messageDTO(row) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `השליחה נכשלה: ${msg}` }, { status: 502 });
  }
}
