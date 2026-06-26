import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Database from "better-sqlite3";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { sendReply } from "@/lib/smtp/send";
import { stableId } from "@/lib/sync/stable-id";
import { messageDTO } from "@/lib/api/serialize";
import type { AccountRow } from "@/lib/db/types";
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
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20MB

type Row = Record<string, unknown>;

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

  const body = (await req.json().catch(() => ({}))) as {
    threadId?: string;
    contactId?: string;
    body?: string;
    bodyHtml?: string | null;
    replyToMessageId?: string | null;
    replyAll?: boolean;
    toOverride?: { address: string; name: string | null }[];
    includeHistory?: boolean;
    fromAddress?: string;
    contact?: Row | null;
    thread?: Row | null;
    threadState?: Row | null;
    messages?: Row[];
    attachments?: { filename: string; contentType: string; dataBase64: string }[];
    creds?: ClientCredsPayload;
  };
  if (!body.threadId || !body.contactId || !body.body || !body.thread) {
    throw new AppError("VALIDATION", { message: "threadId/contactId/body/thread required" });
  }
  // Same per-account SMTP throttle the non-relay /api/send applies — otherwise the
  // relay path is an unbounded send amplifier (spam / provider blacklisting).
  const limited = accountRateLimit(account.id, "send", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  // Bound the payload so a single request can't carry an arbitrarily large body or
  // a pile of huge attachments (request OOM / DB bloat).
  if (
    body.body.length > MAX_BODY ||
    (body.bodyHtml && body.bodyHtml.length > MAX_BODY_HTML) ||
    (body.toOverride && body.toOverride.length > MAX_RECIPIENTS)
  ) {
    throw new AppError("PAYLOAD_TOO_LARGE", { message: "ההודעה ארוכה מדי." });
  }
  let totalAttachmentBytes = 0;
  for (const a of body.attachments ?? []) {
    // base64 decodes to ~3/4 of its length; estimate without allocating.
    totalAttachmentBytes += Math.floor((a.dataBase64?.length ?? 0) * 0.75);
  }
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
        body: body.body!,
        bodyHtml: body.bodyHtml ?? null,
        replyToMessageId: body.replyToMessageId ?? null,
        replyAll: body.replyAll ?? true,
        toOverride: body.toOverride,
        includeHistory: body.includeHistory,
        fromAddress: body.fromAddress,
        attachments: (body.attachments ?? []).map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          content: Buffer.from(a.dataBase64, "base64"),
        })),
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

function hydrateAccountRow(mem: Database.Database, a: AccountRow): void {
  mem
    .prepare(
      `INSERT INTO accounts
         (id, email, display_name, imap_host, imap_port, app_password_enc,
          auth_type, status, created_at, last_sync_at, prefs_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.id, a.email, a.display_name, a.imap_host, a.imap_port, a.app_password_enc,
      a.auth_type, a.status, a.created_at, a.last_sync_at, a.prefs_json,
    );
}

// Column-aware: only writes columns that exist on the table (rows from
// getContactLocal carry a joined custom_name that isn't a contacts column).
function insertRow(mem: Database.Database, table: string, row: Row, accountId: string): void {
  const valid = new Set(
    (mem.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
  const cols = Object.keys(row).filter((c) => c !== "account_id" && valid.has(c));
  if (valid.has("account_id")) cols.push("account_id");
  if (!cols.length) return;
  const placeholders = cols.map(() => "?").join(", ");
  const vals = cols.map((c) => (c === "account_id" ? accountId : bindable(row[c])));
  mem
    .prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`)
    .run(...vals);
}

function bindable(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return JSON.stringify(v);
}
