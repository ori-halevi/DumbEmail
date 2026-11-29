import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { composeNew } from "@/lib/smtp/send";
import { messageDTO } from "@/lib/api/serialize";
import { hydrateAccountRow, type Row } from "@/lib/imap/relay-hydrate";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { stableId } from "@/lib/sync/stable-id";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY = 100_000;
const MAX_BODY_HTML = 1_000_000;
const MAX_RECIPIENTS = 100;
// ~18MB raw: base64 inflates ~33% on the wire, keeping the encoded message under the
// ~25MB providers reject above. Matches relay-send + the client cap.
const MAX_TOTAL_ATTACHMENT_BYTES = 18 * 1024 * 1024;

/**
 * SPIKE (throwaway) — zero-state COMPOSE (open a new conversation). Runs the
 * existing `composeNew` in a :memory: DB (SMTP send + create contact/thread/
 * message), then re-keys the three new rows to the client's deterministic id
 * scheme and returns them for the client to persist. Server stores nothing.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  type ComposeBody = {
    to?: { address: string; name: string | null }[];
    cc?: { address: string; name: string | null }[];
    subject?: string;
    body?: string;
    bodyHtml?: string | null;
    fromAddress?: string;
    // The client's whole-mailbox send-as list — see resolveFrom. Needed most here:
    // this route hydrates no messages at all, so the relay can derive nothing.
    sendAsAddresses?: string[];
    attachments?: { filename: string; contentType: string; dataBase64: string }[];
    creds?: ClientCredsPayload;
  };
  // Attachments arrive as raw multipart parts (smaller + streamed than base64-in-JSON,
  // which bounced past ~11MB); non-file fields ride in a `json` part. Plain JSON still
  // works for a text-only compose.
  const contentType = req.headers.get("content-type") ?? "";
  let body: ComposeBody;
  let uploadedFiles: File[] = [];
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "malformed upload" }, { status: 400 });
    body = JSON.parse(String(form.get("json") ?? "{}")) as ComposeBody;
    uploadedFiles = form.getAll("file").filter((f): f is File => f instanceof File);
  } else {
    body = (await req.json().catch(() => ({}))) as ComposeBody;
  }
  // Files alone are a message. A mail whose text part is empty and whose payload is
  // its attachments is ordinary mail — it is what Gmail itself sends when you attach
  // a file and type nothing — so requiring a body here only forced the CLIENT to
  // invent one, and the filenames it joined together travelled in the real mail as
  // if the person had typed them. What must not be empty is the message as a whole.
  const hasFiles = uploadedFiles.length > 0 || (body.attachments?.length ?? 0) > 0;
  if (!body.to?.length || (!body.body && !hasFiles)) {
    return NextResponse.json({ error: "to/body required" }, { status: 400 });
  }
  const limited = accountRateLimit(account.id, "compose", { limit: 20, windowMs: 60_000 });
  if (limited) return limited;
  if (
    (body.body?.length ?? 0) > MAX_BODY ||
    (body.bodyHtml && body.bodyHtml.length > MAX_BODY_HTML) ||
    body.to.length > MAX_RECIPIENTS ||
    (body.cc && body.cc.length > MAX_RECIPIENTS)
  ) {
    return NextResponse.json({ error: "ההודעה ארוכה מדי." }, { status: 413 });
  }
  // Resolve attachments from the multipart parts (the path the client now uses) or,
  // for back-compat, base64-in-JSON.
  const outgoingAttachments = uploadedFiles.length
    ? await Promise.all(
        uploadedFiles.map(async (f) => ({
          filename: f.name || "attachment",
          contentType: f.type || "application/octet-stream",
          content: Buffer.from(await f.arrayBuffer()),
        })),
      )
    : (body.attachments ?? []).map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        content: Buffer.from(a.dataBase64 ?? "", "base64"),
      }));
  const totalAttachmentBytes = outgoingAttachments.reduce((n, a) => n + a.content.length, 0);
  if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    return NextResponse.json({ error: "הקבצים המצורפים גדולים מדי." }, { status: 413 });
  }

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);

    const { row, threadId, contactId } = await runWithDb(mem, () =>
      composeNew(acct, {
        to: body.to!.map((r) => ({ address: r.address, name: r.name ?? null })),
        cc: body.cc?.map((r) => ({ address: r.address, name: r.name ?? null })),
        subject: body.subject ?? "",
        body: body.body ?? "",
        bodyHtml: body.bodyHtml ?? null,
        fromAddress: body.fromAddress,
        sendAsAddresses: body.sendAsAddresses,
        attachments: outgoingAttachments,
      }),
    );

    // The three fresh rows carry random :memory: ids — re-key to the stable scheme
    // and fix FK refs so they merge cleanly into the client's OPFS store.
    const contactRow = mem.prepare(`SELECT * FROM contacts WHERE id = ?`).get(contactId) as Row;
    const threadRow = mem.prepare(`SELECT * FROM threads WHERE id = ?`).get(threadId) as Row;
    const msgRow = row as unknown as Row;

    const cid = stableId(account.id, "contact", contactRow.email as string);
    const tid = stableId(account.id, "thread", threadRow.thread_key as string);
    const mid = stableId(
      account.id,
      "message",
      (msgRow.message_id as string) || `${msgRow.mailbox}:${msgRow.imap_uid}`,
    );
    contactRow.id = cid;
    threadRow.id = tid;
    threadRow.contact_id = cid;
    msgRow.id = mid;
    msgRow.contact_id = cid;
    msgRow.thread_id = tid;

    return NextResponse.json({
      ok: true,
      threadId: tid,
      contactId: cid,
      message: messageDTO(msgRow as never),
      raw: { contact: contactRow, thread: threadRow, message: msgRow },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-compose נכשל: ${msg}` }, { status: 502 });
  } finally {
    mem.close();
  }
}
