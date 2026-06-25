import { NextResponse } from "next/server";
import { z } from "zod";
import { requireActiveAccount } from "@/lib/auth/session";
import { accountRateLimit } from "@/lib/security/route-limit";
import { sendReply, type OutgoingAttachment } from "@/lib/smtp/send";
import { messageDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // 20MB cap on outgoing attachments

const schema = z.object({
  threadId: z.string().min(1),
  contactId: z.string().min(1),
  body: z.string().min(1, "ההודעה ריקה").max(100_000, "ההודעה ארוכה מדי"),
  bodyHtml: z.string().max(1_000_000).nullable().optional(),
  replyToMessageId: z.string().nullable().optional(),
  replyAll: z.boolean().optional(),
  toOverride: z
    .array(z.object({ address: z.string().max(320), name: z.string().max(200).nullable() }))
    .max(100)
    .optional(),
  includeHistory: z.boolean().optional(),
  fromAddress: z.string().max(320).optional(),
});

export async function POST(req: Request) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  const limited = accountRateLimit(account.id, "send", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;

  // The composer sends multipart/form-data when there are attachments, plain
  // JSON otherwise. Normalize both into the same validated shape.
  let raw: unknown;
  let attachments: OutgoingAttachment[] = [];
  const contentType = req.headers.get("content-type") ?? "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const toOverrideRaw = form.get("toOverride");
      raw = {
        threadId: form.get("threadId"),
        contactId: form.get("contactId"),
        body: form.get("body"),
        bodyHtml: form.get("bodyHtml") || null,
        replyToMessageId: form.get("replyToMessageId") || null,
        replyAll: form.get("replyAll") === "true",
        toOverride:
          typeof toOverrideRaw === "string" ? JSON.parse(toOverrideRaw) : undefined,
        includeHistory: form.get("includeHistory") === "true",
        fromAddress: form.get("fromAddress") || undefined,
      };
      let total = 0;
      for (const f of form.getAll("files")) {
        if (typeof f === "string") continue;
        const buf = Buffer.from(await f.arrayBuffer());
        total += buf.length;
        if (total > MAX_TOTAL_BYTES) {
          return NextResponse.json(
            { error: "הקבצים המצורפים גדולים מדי (עד 20MB)" },
            { status: 413 },
          );
        }
        attachments.push({
          filename: f.name || "attachment",
          content: buf,
          contentType: f.type || "application/octet-stream",
        });
      }
    } else {
      raw = await req.json();
    }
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
    const row = await sendReply(account, {
      threadId: parsed.data.threadId,
      contactId: parsed.data.contactId,
      body: parsed.data.body,
      bodyHtml: parsed.data.bodyHtml ?? null,
      replyToMessageId: parsed.data.replyToMessageId ?? null,
      replyAll: parsed.data.replyAll ?? true,
      toOverride: parsed.data.toOverride,
      includeHistory: parsed.data.includeHistory,
      fromAddress: parsed.data.fromAddress,
      attachments,
    });
    return NextResponse.json({ ok: true, message: messageDTO(row) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `השליחה נכשלה: ${msg}` }, { status: 502 });
  }
}
