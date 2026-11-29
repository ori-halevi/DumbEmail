import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { sendReply } from "@/lib/smtp/send";
import { stableId } from "@/lib/sync/stable-id";
import { messageDTO } from "@/lib/api/serialize";
import { hydrateAccountRow, insertRow, type Row } from "@/lib/imap/relay-hydrate";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { AppError } from "@/lib/errors/contract";
import { withRoute, requireAccount } from "@/lib/errors/server";

export const runtime = "nodejs";
export const maxDuration = 60;

// Mirror the limits the non-relay /api/send enforces, so the relay path can't be
// used to bypass the per-account SMTP throttle or the outgoing-size caps.
const MAX_BODY = 100_000;
const MAX_BODY_HTML = 1_000_000;
const MAX_RECIPIENTS = 100;
// ~18MB of RAW attachment bytes: base64 inflates ~33% on the wire, so this keeps the
// encoded message under the ~25MB most providers (Gmail) reject above — rejecting an
// undeliverable set here with a clear error instead of letting the SMTP send bounce.
const MAX_TOTAL_ATTACHMENT_BYTES = 18 * 1024 * 1024;

/**
 * SPIKE (throwaway) — zero-state SEND (text replies; attachments fall back to the
 * server route for now). The client ships the thread context (thread + contact +
 * messages) it holds in OPFS; the relay hydrates a :memory: DB, runs the existing
 * `sendReply` (SMTP send + append-to-Sent + insert the sent message), re-keys the
 * new row to the client's deterministic id scheme, and returns it for the client
 * to persist. The server keeps nothing on disk.
 */
export const POST = withRoute(async (req: NextRequest) => {
  const account = requireAccount(await requireActiveAccount());

  type SendBody = {
    threadId?: string;
    contactId?: string;
    body?: string;
    bodyHtml?: string | null;
    replyToMessageId?: string | null;
    replyAll?: boolean;
    toOverride?: { address: string; name: string | null }[];
    includeHistory?: boolean;
    fromAddress?: string;
    // The client's whole-mailbox send-as list (our :memory: DB only holds this
    // thread's slice of Sent, so it can't derive it) — see resolveFrom.
    sendAsAddresses?: string[];
    contact?: Row | null;
    thread?: Row | null;
    threadState?: Row | null;
    messages?: Row[];
    attachments?: { filename: string; contentType: string; dataBase64: string }[];
    creds?: ClientCredsPayload;
  };
  // Attachments arrive as raw multipart parts (smaller + streamed than base64-in-
  // JSON, which bounced past ~11MB of files); the non-file fields ride in a `json`
  // part. A plain JSON body (no attachments) still works for text-only sends.
  const contentType = req.headers.get("content-type") ?? "";
  let body: SendBody;
  let uploadedFiles: File[] = [];
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) throw new AppError("VALIDATION", { message: "malformed upload" });
    body = JSON.parse(String(form.get("json") ?? "{}")) as SendBody;
    uploadedFiles = form.getAll("file").filter((f): f is File => f instanceof File);
  } else {
    body = (await req.json().catch(() => ({}))) as SendBody;
  }
  // Files alone are a message: a mail whose text part is empty and whose payload is
  // its attachments is ordinary mail (it is what Gmail sends when you attach a file
  // and type nothing). Demanding a body here only made the CLIENT invent one, and
  // the joined filenames then travelled in the real mail as if they had been typed.
  const hasFiles = uploadedFiles.length > 0 || (body.attachments?.length ?? 0) > 0;
  if (!body.threadId || !body.contactId || !body.thread || (!body.body && !hasFiles)) {
    throw new AppError("VALIDATION", { message: "threadId/contactId/body/thread required" });
  }
  // Same per-account SMTP throttle the non-relay /api/send applies — otherwise the
  // relay path is an unbounded send amplifier (spam / provider blacklisting).
  const limited = accountRateLimit(account.id, "send", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  // Bound the payload so a single request can't carry an arbitrarily large body or
  // a pile of huge attachments (request OOM / DB bloat).
  if (
    (body.body?.length ?? 0) > MAX_BODY ||
    (body.bodyHtml && body.bodyHtml.length > MAX_BODY_HTML) ||
    (body.toOverride && body.toOverride.length > MAX_RECIPIENTS)
  ) {
    throw new AppError("PAYLOAD_TOO_LARGE", { message: "ההודעה ארוכה מדי." });
  }
  // Resolve attachments to {filename, contentType, content:Buffer} from the multipart
  // parts (the path the client now uses) or, for back-compat, base64-in-JSON.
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
    throw new AppError("PAYLOAD_TOO_LARGE", { message: "הקבצים המצורפים גדולים מדי." });
  }

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    if (body.contact) insertRow(mem, "contacts", body.contact, account.id);
    insertRow(mem, "threads", body.thread, account.id);
    // Owner-local thread state (silent_bcc) so sendReply's getThreadSilentBcc finds
    // the persistent silent members to auto-Bcc on this send.
    if (body.threadState) insertRow(mem, "thread_state", body.threadState, account.id);
    for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);

    const newRow = (await runWithDb(mem, () =>
      sendReply(acct, {
        threadId: body.threadId!,
        contactId: body.contactId!,
        body: body.body ?? "",
        bodyHtml: body.bodyHtml ?? null,
        replyToMessageId: body.replyToMessageId ?? null,
        replyAll: body.replyAll ?? true,
        toOverride: body.toOverride,
        includeHistory: body.includeHistory,
        fromAddress: body.fromAddress,
        sendAsAddresses: body.sendAsAddresses,
        attachments: outgoingAttachments,
      }),
    )) as unknown as Row;

    // Re-key the new message to the client's stable id scheme (thread_id/contact_id
    // already reference the client's stable ids — we hydrated them). Then serialize.
    const key =
      (newRow.message_id as string) || `${newRow.mailbox}:${newRow.imap_uid}`;
    newRow.id = stableId(account.id, "message", key);

    // The thread aggregates (last message / snippet / count) were recomputed in
    // :memory: — return the fresh thread row too so the chat list updates. Read it
    // with a plain `SELECT *` (NOT getThread, which JOINs in thread_state +
    // computes an in_inbox alias): the client upserts this straight into its bare
    // `threads` table, and those extra columns (custom_name/muted/archived/
    // silent_bcc/in_inbox) don't exist there — the upsert would throw and surface a
    // ghost "send failed" even though the mail already went out.
    const freshThread = mem
      .prepare(`SELECT * FROM threads WHERE id = ?`)
      .get(body.threadId!) as Row | undefined;

    return NextResponse.json({
      ok: true,
      message: messageDTO(newRow as never),
      raw: newRow,
      rawThread: freshThread ?? null,
    });
  } catch (err) {
    // The SMTP send / append-to-Sent failed. Return a SAFE, generic message; the
    // real failure (which can name the user's mail host / auth detail) is kept in
    // `cause` for the structured log only — never echoed to the client.
    if (AppError.is(err)) throw err;
    throw new AppError("UPSTREAM_SMTP", { cause: err });
  } finally {
    mem.close();
  }
});
