import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Database from "better-sqlite3";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { forwardMessages } from "@/lib/smtp/send";
import type { AccountRow } from "@/lib/db/types";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { stableId } from "@/lib/sync/stable-id";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_MESSAGE_IDS = 50;
const MAX_RECIPIENTS = 100;

type Row = Record<string, unknown>;

/**
 * SPIKE (throwaway) — zero-state FORWARD. Client ships the source message rows
 * (with bodies) + any existing target (contact/thread + its messages) it holds;
 * the relay hydrates a :memory: DB, runs the existing `forwardMessages`, then
 * re-keys the target contact/thread/messages to the client's stable id scheme and
 * returns them for the client to persist. Server stores nothing.
 * (Attachments on the source aren't synced to OPFS yet, so inline/eml forwards
 * carry text/HTML only for now.)
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    messageIds?: string[];
    threadId?: string;
    contactId?: string;
    to?: { address: string; name: string | null }[];
    mode?: "inline" | "plain" | "eml";
    note?: string;
    noteHtml?: string | null;
    fromAddress?: string;
    sourceMessages?: Row[];
    targetContact?: Row | null;
    targetThread?: Row | null;
    targetMessages?: Row[];
    creds?: ClientCredsPayload;
  };
  if (!body.messageIds?.length || !body.mode) {
    return NextResponse.json({ error: "messageIds/mode required" }, { status: 400 });
  }
  const limited = accountRateLimit(account.id, "forward", { limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  if (body.messageIds.length > MAX_MESSAGE_IDS || (body.to && body.to.length > MAX_RECIPIENTS)) {
    return NextResponse.json({ error: "יותר מדי הודעות או נמענים." }, { status: 413 });
  }

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    for (const m of body.sourceMessages ?? []) insertRow(mem, "messages", m, account.id);
    if (body.targetContact) insertRow(mem, "contacts", body.targetContact, account.id);
    if (body.targetThread) insertRow(mem, "threads", body.targetThread, account.id);
    for (const m of body.targetMessages ?? []) insertRow(mem, "messages", m, account.id);

    const { threadId, contactId } = await runWithDb(mem, () =>
      forwardMessages(acct, {
        messageIds: body.messageIds!,
        threadId: body.threadId,
        contactId: body.contactId,
        to: body.to?.map((r) => ({ address: r.address, name: r.name ?? null })),
        mode: body.mode!,
        note: body.note,
        noteHtml: body.noteHtml,
        fromAddress: body.fromAddress,
      }),
    );

    // Read the resulting target + its messages, re-key to the stable scheme.
    const contacts = mem.prepare(`SELECT * FROM contacts WHERE id = ?`).all(contactId) as Row[];
    const threads = mem.prepare(`SELECT * FROM threads WHERE id = ?`).all(threadId) as Row[];
    const messages = mem
      .prepare(`SELECT * FROM messages WHERE thread_id = ?`)
      .all(threadId) as Row[];
    rekey(account.id, contacts, threads, messages);

    return NextResponse.json({
      ok: true,
      threadId: stableId(account.id, "thread", String(threads[0]?.thread_key ?? threadId)),
      contactId: stableId(account.id, "contact", String(contacts[0]?.email ?? contactId)),
      raw: { contacts, threads, messages },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-forward נכשל: ${msg}` }, { status: 502 });
  } finally {
    mem.close();
  }
}

function rekey(accountId: string, contacts: Row[], threads: Row[], messages: Row[]): void {
  const cMap = new Map<string, string>();
  for (const c of contacts) {
    const sid = stableId(accountId, "contact", c.email as string);
    cMap.set(c.id as string, sid);
    c.id = sid;
  }
  const tMap = new Map<string, string>();
  for (const t of threads) {
    const sid = stableId(accountId, "thread", t.thread_key as string);
    tMap.set(t.id as string, sid);
    t.id = sid;
    if (t.contact_id) t.contact_id = cMap.get(t.contact_id as string) ?? t.contact_id;
  }
  for (const m of messages) {
    const key = (m.message_id as string) || `${m.mailbox}:${m.imap_uid}`;
    m.id = stableId(accountId, "message", key);
    if (m.contact_id) m.contact_id = cMap.get(m.contact_id as string) ?? m.contact_id;
    if (m.thread_id) m.thread_id = tMap.get(m.thread_id as string) ?? m.thread_id;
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
