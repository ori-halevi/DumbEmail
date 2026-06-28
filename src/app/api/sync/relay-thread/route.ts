import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Database from "better-sqlite3";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import {
  getContact,
  getThread,
  getThreadMessages,
  getInlineAttachmentsForThread,
} from "@/lib/db/queries";
import { openThread } from "@/lib/imap/sync";
import { contactDTO, messageDTO, threadDTO } from "@/lib/api/serialize";
import type { AccountRow } from "@/lib/db/types";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";

export const runtime = "nodejs";
export const maxDuration = 120;

type Row = Record<string, unknown>;

/**
 * SPIKE (throwaway) — the zero-state path for OPENING a thread.
 *
 * Messages are special: rendering one needs the security-sensitive messageDTO
 * (HTML sanitize + quote split) AND opening a thread may need to fetch missing
 * bodies from IMAP. So instead of replicating that serializer in the browser, the
 * client ships the thread's rows here; the relay hydrates them into a :memory: DB,
 * runs openThread (fetches any missing bodies via IMAP), serializes with the SAME
 * server serializer, and returns the DTOs — plus the raw rows (now with bodies)
 * for the client to persist. The server keeps nothing on disk.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    threadId?: string;
    withBodies?: boolean;
    // Commit "the user actually read this": flip \Seen, recompute the badge, and
    // auto-send any pending MDN. Kept separate from withBodies so a body fetch that
    // the user abandoned mid-load never marks the thread read (see openThread).
    markRead?: boolean;
    contact?: Row | null;
    thread?: Row | null;
    threadState?: Row | null;
    messages?: Row[];
    creds?: ClientCredsPayload;
  };
  const { threadId, withBodies, markRead, contact, thread, threadState, messages = [] } = body;
  if (!threadId || !thread) {
    return NextResponse.json({ error: "threadId/thread required" }, { status: 400 });
  }
  // One real thread never holds thousands of messages; bound the hydration loop so a
  // hostile/buggy client can't pin a core building the :memory: DB, and throttle the
  // IMAP body-fetch per account.
  if (messages.length > 2_000) {
    return NextResponse.json({ error: "too many messages" }, { status: 413 });
  }
  const limited = accountRateLimit(account.id, "thread", { limit: 120, windowMs: 60_000 });
  if (limited) return limited;
  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    if (contact) insertRow(mem, "contacts", contact, account.id);
    insertRow(mem, "threads", thread, account.id);
    // Owner-local thread state so getThread's threadDTO carries silent_bcc back —
    // else the silent-member list is wiped from the UI on every thread open.
    if (threadState) insertRow(mem, "thread_state", threadState, account.id);
    for (const m of messages) insertRow(mem, "messages", m, account.id);

    // Fetch any missing bodies from IMAP, and/or commit the read (flip \Seen + MDN)
    // when markRead — the reason this can't be a pure local read. The two are
    // separate calls so an abandoned body load never confirms an unread message.
    let bodiesError = false;
    if (withBodies || markRead) {
      const r = await runWithDb(mem, () => openThread(acct, threadId, { markRead: !!markRead }));
      bodiesError = r.bodiesError;
    }

    // Read back + serialize with the real server serializer (inside the scope so
    // the queries hit the :memory: DB).
    const { freshThread, contactRow, msgs, inlineRows } = runWithDb(mem, () => {
      const ft = getThread(account.id, threadId);
      const cr = ft ? getContact(account.id, ft.contact_id) : undefined;
      const ms = getThreadMessages(account.id, threadId);
      // Only when we actually fetched bodies are there freshly-downloaded inline
      // bytes to ship; the metadata-only preloads (withBodies=false) skip this.
      const inl = withBodies || markRead ? getInlineAttachmentsForThread(account.id, threadId) : [];
      return { freshThread: ft, contactRow: cr, msgs: ms, inlineRows: inl };
    });
    if (!freshThread) {
      return NextResponse.json({ error: "thread not found" }, { status: 404 });
    }

    // Inline image bytes we ALREADY downloaded while fetching bodies — shipped so
    // the client renders cid: images without a second IMAP round-trip per part (that
    // trip re-pays the full ~1s connect + mailbox-SELECT). Bounded so a thread full
    // of large embedded images can't bloat the response; anything past the budget is
    // dropped and the client's lazy per-part fetch (unchanged) covers it.
    const INLINE_BUDGET = 8 * 1024 * 1024;
    const inlineParts: {
      messageId: string;
      index: number;
      contentType: string | null;
      dataBase64: string;
    }[] = [];
    let inlineBytes = 0;
    for (const r of inlineRows) {
      if (!r.data) continue;
      if (inlineBytes + r.data.length > INLINE_BUDGET) continue;
      inlineBytes += r.data.length;
      inlineParts.push({
        messageId: r.message_id,
        index: r.idx,
        contentType: r.content_type,
        dataBase64: r.data.toString("base64"),
      });
    }
    const messageDTOs = msgs.map(messageDTO);

    return NextResponse.json({
      ok: true,
      thread: threadDTO(freshThread),
      contact: contactRow ? contactDTO(contactRow) : null,
      messages: messageDTOs,
      bodiesError,
      // Inline image bytes (cid:) the relay already had — the client uses these
      // directly instead of a per-part relay-attachment round-trip.
      inlineParts,
      // Raw rows (now with any fetched bodies) so the client can persist them —
      // ids are the client's own (stable), so they upsert in place.
      rawMessages: msgs as unknown as Row[],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-thread נכשל: ${msg}` }, { status: 502 });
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

// Generic INSERT OR IGNORE from a row's own keys (client rows match the shared
// schema). account_id is forced to the authenticated account, never trusted.
// Column-aware: only writes columns that exist on the table, so rows carrying
// joined extras (e.g. getContactLocal returns contacts.* PLUS contact_state.
// custom_name) don't fail with "table has no column named …".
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
