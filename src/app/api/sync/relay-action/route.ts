import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Database from "better-sqlite3";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { getMessage, markMdnSent } from "@/lib/db/queries";
import {
  setMessageFlag,
  deleteMessage,
  setContactSeen,
  setThreadSeen,
  setContactInbox,
  setThreadInbox,
  deleteThread,
  deleteContact,
} from "@/lib/imap/sync";
import { messageDTO } from "@/lib/api/serialize";
import type { AccountRow } from "@/lib/db/types";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { sendUnsubscribeMail, sendCalendarReply, sendMdn } from "@/lib/smtp/send";
import { buildReplyIcs, icsStamp, type ParsedIcs } from "@/lib/mail/ical";

const RSVP_STATUS = { accepted: "ACCEPTED", declined: "DECLINED", tentative: "TENTATIVE" } as const;
const RSVP_PREFIX = { ACCEPTED: "Accepted", DECLINED: "Declined", TENTATIVE: "Tentative" };

export const runtime = "nodejs";
export const maxDuration = 60;

type Row = Record<string, unknown>;

/**
 * SPIKE (throwaway) — zero-state path for WRITE actions that have an IMAP side
 * (so they can't be pure-local). The client ships the row(s) the action touches;
 * the relay hydrates them into a :memory: DB, runs the EXISTING IMAP action, and
 * returns the updated row(s) for the client to persist. Server stores nothing.
 *
 * Starts with `flag` (star/unstar a single message); seen / inbox-move / delete
 * follow the same hydrate-then-run shape.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    kind?: string;
    messageId?: string;
    flagged?: boolean;
    message?: Row | null;
    threadId?: string;
    contactId?: string;
    seen?: boolean;
    inInbox?: boolean;
    contact?: Row | null;
    thread?: Row | null;
    threads?: Row[];
    messages?: Row[];
    mailto?: { to: string; subject: string; body: string };
    calendarJson?: string;
    status?: "accepted" | "declined" | "tentative";
    creds?: ClientCredsPayload;
  };
  // Bound the client-shipped row arrays before we hydrate them into a :memory: DB,
  // exactly as relay-spike/relay-thread do. Without a cap a hostile/buggy client
  // could ship millions of rows and pin a core building the throwaway DB (RAM
  // growth within the rate limit). A real thread/contact never approaches this.
  const MAX_ROWS = 5000;
  if ((body.messages?.length ?? 0) > MAX_ROWS || (body.threads?.length ?? 0) > MAX_ROWS) {
    return NextResponse.json({ error: "too many rows" }, { status: 413 });
  }
  // Each action with an IMAP side opens a connection; throttle per account (high
  // ceiling so a multi-select burst of stars/reads still goes through).
  const limited = accountRateLimit(account.id, "relay-action", { limit: 240, windowMs: 60_000 });
  if (limited) return limited;
  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);

    switch (body.kind) {
      case "flag": {
        if (!body.messageId || !body.message) {
          return NextResponse.json({ error: "messageId/message required" }, { status: 400 });
        }
        insertRow(mem, "messages", body.message, account.id);
        await runWithDb(mem, () => setMessageFlag(acct, body.messageId!, body.flagged ?? false));
        const raw = runWithDb(mem, () => getMessage(account.id, body.messageId!));
        if (!raw) return NextResponse.json({ error: "message not found" }, { status: 404 });
        return NextResponse.json({
          ok: true,
          message: messageDTO(raw),
          raw: raw as unknown as Row,
        });
      }
      case "seenThread": {
        if (!body.threadId || !body.thread) {
          return NextResponse.json({ error: "threadId/thread required" }, { status: 400 });
        }
        insertRow(mem, "threads", body.thread, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => setThreadSeen(acct, body.threadId!, body.seen ?? true));
        const rawMessages = mem
          .prepare(`SELECT * FROM messages WHERE thread_id = ?`)
          .all(body.threadId) as Row[];
        // setThreadSeen recomputed the thread's unread_count in :memory:; ship the
        // bare thread row back so the client persists the new badge to OPFS (else a
        // list reload re-reads the stale count and the mark-read/unread reverts).
        const rawThread = mem
          .prepare(`SELECT * FROM threads WHERE id = ?`)
          .get(body.threadId) as Row | undefined;
        return NextResponse.json({ ok: true, rawMessages, rawThread: rawThread ?? null });
      }
      case "seenContact": {
        if (!body.contactId) {
          return NextResponse.json({ error: "contactId required" }, { status: 400 });
        }
        for (const t of body.threads ?? []) insertRow(mem, "threads", t, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => setContactSeen(acct, body.contactId!, body.seen ?? true));
        const rawMessages = mem
          .prepare(`SELECT * FROM messages WHERE contact_id = ?`)
          .all(body.contactId) as Row[];
        // setContactSeen recomputed the contact's (and its threads') unread_count in
        // :memory:; ship those bare rows back so the OPFS aggregate matches (else the
        // list reload reverts the just-applied read/unread state).
        const rawContact = mem
          .prepare(`SELECT * FROM contacts WHERE id = ?`)
          .get(body.contactId) as Row | undefined;
        const rawThreads = mem
          .prepare(`SELECT * FROM threads WHERE contact_id = ?`)
          .all(body.contactId) as Row[];
        return NextResponse.json({
          ok: true,
          rawMessages,
          rawContact: rawContact ?? null,
          rawThreads,
        });
      }
      case "inboxThread": {
        if (!body.threadId || !body.thread) {
          return NextResponse.json({ error: "threadId/thread required" }, { status: 400 });
        }
        insertRow(mem, "threads", body.thread, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => setThreadInbox(acct, body.threadId!, body.inInbox ?? true));
        const rawMessages = mem
          .prepare(`SELECT * FROM messages WHERE thread_id = ?`)
          .all(body.threadId) as Row[];
        return NextResponse.json({ ok: true, rawMessages });
      }
      case "inboxContact": {
        if (!body.contactId) {
          return NextResponse.json({ error: "contactId required" }, { status: 400 });
        }
        if (body.contact) insertRow(mem, "contacts", body.contact, account.id);
        for (const t of body.threads ?? []) insertRow(mem, "threads", t, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => setContactInbox(acct, body.contactId!, body.inInbox ?? true));
        const rawMessages = mem
          .prepare(`SELECT * FROM messages WHERE contact_id = ?`)
          .all(body.contactId) as Row[];
        return NextResponse.json({ ok: true, rawMessages });
      }
      case "delete": {
        if (!body.messageId || !body.message) {
          return NextResponse.json({ error: "messageId/message required" }, { status: 400 });
        }
        insertRow(mem, "messages", body.message, account.id);
        // Moves the message to the user's Trash (IMAP) and tombstones it; the
        // client mirrors the local delete + tombstone into OPFS on ok.
        await runWithDb(mem, () => deleteMessage(acct, body.messageId!));
        return NextResponse.json({ ok: true });
      }
      case "deleteThread": {
        if (!body.threadId || !body.thread) {
          return NextResponse.json({ error: "threadId/thread required" }, { status: 400 });
        }
        insertRow(mem, "threads", body.thread, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => deleteThread(acct, body.threadId!));
        return NextResponse.json({ ok: true });
      }
      case "deleteContact": {
        if (!body.contactId) {
          return NextResponse.json({ error: "contactId required" }, { status: 400 });
        }
        if (body.contact) insertRow(mem, "contacts", body.contact, account.id);
        for (const t of body.threads ?? []) insertRow(mem, "threads", t, account.id);
        for (const m of body.messages ?? []) insertRow(mem, "messages", m, account.id);
        await runWithDb(mem, () => deleteContact(acct, body.contactId!));
        return NextResponse.json({ ok: true });
      }
      case "sendReceipt": {
        // Reply to a sender's read-receipt request with our own MDN — only ever on
        // the user's deliberate tap. We need the message row (for dn_to + the
        // original Message-ID + subject); mark it sent so it's a one-time action.
        if (!body.messageId || !body.message) {
          return NextResponse.json({ error: "messageId/message required" }, { status: 400 });
        }
        insertRow(mem, "messages", body.message, account.id);
        const raw = runWithDb(mem, () => getMessage(account.id, body.messageId!));
        if (!raw) return NextResponse.json({ error: "message not found" }, { status: 404 });
        if (!raw.dn_to) {
          return NextResponse.json({ error: "no read-receipt was requested" }, { status: 400 });
        }
        await sendMdn(acct, {
          to: raw.dn_to,
          originalMessageId: raw.message_id,
          subject: raw.subject,
        });
        runWithDb(mem, () => markMdnSent(account.id, body.messageId!));
        const updated = runWithDb(mem, () => getMessage(account.id, body.messageId!));
        return NextResponse.json({
          ok: true,
          message: messageDTO(updated!),
          raw: updated as unknown as Row,
        });
      }
      case "unsubscribe": {
        if (!body.mailto) {
          return NextResponse.json({ error: "mailto required" }, { status: 400 });
        }
        await sendUnsubscribeMail(acct, body.mailto);
        return NextResponse.json({ ok: true, method: "mailto" });
      }
      case "rsvp": {
        if (!body.calendarJson || !body.status) {
          return NextResponse.json({ error: "calendarJson/status required" }, { status: 400 });
        }
        let cal: ParsedIcs;
        try {
          cal = JSON.parse(body.calendarJson) as ParsedIcs;
        } catch {
          return NextResponse.json({ error: "invalid calendar" }, { status: 400 });
        }
        if (!cal.event?.organizer) {
          return NextResponse.json({ error: "cannot reply to this invite" }, { status: 400 });
        }
        const partstat = RSVP_STATUS[body.status];
        const ics = buildReplyIcs(cal.event, acct.email, partstat, icsStamp(new Date()));
        await sendCalendarReply(acct, {
          to: cal.event.organizer,
          subject: `${RSVP_PREFIX[partstat]}: ${cal.event.summary ?? "(meeting)"}`,
          ics,
        });
        return NextResponse.json({ ok: true, status: partstat });
      }
      default:
        return NextResponse.json({ error: `unknown action: ${body.kind}` }, { status: 400 });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-action נכשל: ${msg}` }, { status: 502 });
  } finally {
    mem.close();
  }
}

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

// Generic INSERT OR IGNORE from a row's own keys; account_id forced to the
// authenticated account, never trusted from the payload.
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
