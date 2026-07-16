import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { saveDraft, saveNewDraft, discardImapDraft } from "@/lib/smtp/send";
import { listImapDrafts } from "@/lib/imap/client";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import { hydrateAccountRow, insertRow, type Row } from "@/lib/imap/relay-hydrate";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { AppError } from "@/lib/errors/contract";
import { withRoute, requireAccount } from "@/lib/errors/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY = 100_000;
const MAX_BODY_HTML = 1_000_000;

/**
 * Zero-state DRAFT mirror — persist the composer's unsent text into the user's REAL
 * IMAP Drafts mailbox so a half-written reply exists in the actual account (visible
 * in Gmail/Apple Mail, synced to other devices), not only in the browser's OPFS.
 *
 *  · kind:"save"   → the client ships the thread context it holds in OPFS (thread +
 *                    contact + messages); the relay hydrates a :memory: DB, runs
 *                    `saveDraft` (build MIME + delete the prior draft + APPEND \Draft),
 *                    and returns where it landed {uid, mailbox} for the client to record.
 *  · kind:"delete" → remove a previously-mirrored draft by {mailbox, uid} (on send/discard).
 *
 * The server keeps nothing on disk; everything runs in RAM and is forgotten.
 */
export const POST = withRoute(async (req: NextRequest) => {
  const account = requireAccount(await requireActiveAccount());

  type DraftBody = {
    kind?: "save" | "saveNew" | "delete" | "list";
    threadId?: string;
    contactId?: string;
    body?: string;
    bodyHtml?: string | null;
    replyToMessageId?: string | null;
    replyAll?: boolean;
    toOverride?: { address: string; name: string | null }[];
    // saveNew (thread-less new-conversation draft): the recipients + subject.
    to?: { address: string; name: string | null }[];
    subject?: string;
    fromAddress?: string;
    sendAsAddresses?: string[]; // see resolveFrom
    prev?: { mailbox: string; uid: number } | null;
    // delete:
    mailbox?: string;
    uid?: number;
    // hydration context (save):
    contact?: Row | null;
    thread?: Row | null;
    threadState?: Row | null;
    messages?: Row[];
    creds?: ClientCredsPayload;
  };
  const body = (await req.json().catch(() => ({}))) as DraftBody;

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  // Bound the IMAP write rate per account so this path can't be turned into an
  // unbounded APPEND/DELETE amplifier against the user's mail host.
  const limited = accountRateLimit(account.id, "draft", { limit: 60, windowMs: 60_000 });
  if (limited) return limited;

  if (body.kind === "list") {
    // READ-ONLY snapshot of the real Drafts mailbox — never mutates it. Sanitize each
    // draft's HTML here (it could be authored by another client / crafted) before it's
    // handed to the browser to restore into the composer.
    const { drafts, complete } = await listImapDrafts(acct);
    return NextResponse.json({
      ok: true,
      complete,
      drafts: drafts.map((d) => ({
        uid: d.uid,
        mailbox: d.mailbox,
        inReplyTo: d.inReplyTo,
        references: d.references,
        to: d.to,
        subject: d.subject,
        html: d.html ? sanitizeEmailHtml(d.html) : null,
        text: d.text,
        date: d.date,
      })),
    });
  }

  if (body.kind === "saveNew") {
    // A NEW-conversation draft — no thread context to hydrate, so this runs straight
    // against IMAP (build MIME + optional replace-prev + APPEND \Draft). Returns where
    // it landed so the client can replace/delete it later.
    if (!body.to?.length) throw new AppError("VALIDATION", { message: "to required" });
    if ((body.body && body.body.length > MAX_BODY) || (body.bodyHtml && body.bodyHtml.length > MAX_BODY_HTML)) {
      throw new AppError("PAYLOAD_TOO_LARGE", { message: "הטיוטה ארוכה מדי." });
    }
    try {
      const res = await saveNewDraft(acct, {
        to: body.to,
        subject: body.subject ?? "",
        body: body.body ?? "",
        bodyHtml: body.bodyHtml ?? null,
        fromAddress: body.fromAddress,
        sendAsAddresses: body.sendAsAddresses,
        prev: body.prev ?? null,
      });
      return NextResponse.json({ ok: true, uid: res.uid, mailbox: res.mailbox });
    } catch (err) {
      if (AppError.is(err)) throw err;
      throw new AppError("UPSTREAM_IMAP", { cause: err });
    }
  }

  if (body.kind === "delete") {
    if (!body.mailbox || !body.uid) {
      throw new AppError("VALIDATION", { message: "mailbox/uid required" });
    }
    try {
      await discardImapDraft(acct, body.mailbox, body.uid);
    } catch (err) {
      // Best-effort cleanup — a failed delete just leaves a stray draft, never an error.
      console.error("[relay-draft] discard failed:", err);
    }
    return NextResponse.json({ ok: true });
  }

  if (!body.threadId || !body.contactId || !body.thread) {
    throw new AppError("VALIDATION", { message: "threadId/contactId/thread required" });
  }
  if ((body.body && body.body.length > MAX_BODY) || (body.bodyHtml && body.bodyHtml.length > MAX_BODY_HTML)) {
    throw new AppError("PAYLOAD_TOO_LARGE", { message: "הטיוטה ארוכה מדי." });
  }

  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    if (body.contact) insertRow(mem, "contacts", body.contact, account.id);
    insertRow(mem, "threads", body.thread, account.id);
    if (body.threadState) insertRow(mem, "thread_state", body.threadState, account.id);
    for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);

    const res = await runWithDb(mem, () =>
      saveDraft(acct, {
        threadId: body.threadId!,
        contactId: body.contactId!,
        body: body.body ?? "",
        bodyHtml: body.bodyHtml ?? null,
        replyToMessageId: body.replyToMessageId ?? null,
        replyAll: body.replyAll ?? true,
        toOverride: body.toOverride,
        fromAddress: body.fromAddress,
        sendAsAddresses: body.sendAsAddresses,
        prev: body.prev ?? null,
      }),
    );
    return NextResponse.json({ ok: true, uid: res.uid, mailbox: res.mailbox });
  } catch (err) {
    if (AppError.is(err)) throw err;
    throw new AppError("UPSTREAM_IMAP", { cause: err });
  } finally {
    mem.close();
  }
});
