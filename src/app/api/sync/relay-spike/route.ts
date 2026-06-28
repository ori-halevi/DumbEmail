import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { markAccountSynced } from "@/lib/db/queries";
import type { AccountRow, SyncStateRow } from "@/lib/db/types";
import { syncAccount, backfillAccount, searchAndImport } from "@/lib/imap/sync";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { stableId } from "@/lib/sync/stable-id";

type Row = Record<string, unknown>;

// A message's stable natural key — Message-ID, or mailbox:UID when it has none.
// Used to match server rows against the client's uploaded reconcile stubs.
function msgKey(m: Row): string {
  return (m.message_id as string) || `${m.mailbox}:${m.imap_uid}`;
}

function rekeyDelta(
  accountId: string,
  contacts: Row[],
  threads: Row[],
  messages: Row[],
): void {
  const contactMap = new Map<string, string>();
  for (const c of contacts) {
    const sid = stableId(accountId, "contact", c.email as string);
    contactMap.set(c.id as string, sid);
    c.id = sid;
  }
  const threadMap = new Map<string, string>();
  for (const t of threads) {
    const sid = stableId(accountId, "thread", t.thread_key as string);
    threadMap.set(t.id as string, sid);
    t.id = sid;
    if (t.contact_id) t.contact_id = contactMap.get(t.contact_id as string) ?? t.contact_id;
  }
  for (const m of messages) {
    // Message-ID is the stable identity; fall back to mailbox+UID when absent.
    const key = (m.message_id as string) || `${m.mailbox}:${m.imap_uid}`;
    m.id = stableId(accountId, "message", key);
    if (m.contact_id) m.contact_id = contactMap.get(m.contact_id as string) ?? m.contact_id;
    if (m.thread_id) m.thread_id = threadMap.get(m.thread_id as string) ?? m.thread_id;
  }
}

export const runtime = "nodejs";
export const maxDuration = 120;

/** What the client persists between sessions and re-supplies on the next sync. */
interface ClientState {
  syncState?: SyncStateRow[]; // the per-mailbox UID cursors (the key to incremental)
  tombstones?: string[]; // deleted Message-IDs — so "deleted for me" never resurrects
  stubs?: Row[]; // recent message stubs (no body) so reconcile can detect flag/expunge
  threadStubs?: Row[]; // recent thread identity rows so the engine can re-file replies
  mode?: "new" | "older" | "search"; // older → backfill; search → IMAP SEARCH+import
  query?: string; // for mode "search"
  max?: number; // for mode "search"
  creds?: ClientCredsPayload; // browser-supplied mailbox creds (so the server needs none)
}

interface FlagUpdate {
  id: string;
  seen: number;
  flagged: number;
  in_inbox: number;
  // Read receipt (MDN) time on a sent message. Propagated alongside flag changes
  // since both are in-place updates; echoes the unchanged value on a flag-only diff.
  read_receipt_at: number | null;
  // Delivery state ('sent' | 'bounced'): a DSN can flip it. Same in-place channel.
  send_state: string | null;
  // The parsed bounce reason, set with the 'bounced' flip. Same channel.
  bounce_reason: string | null;
}

/**
 * The zero-state sync relay (incremental round-trip).
 *
 * Runs the REAL sync engine (sync.ts, unchanged) against a fresh in-memory DB
 * hydrated ONLY from client-supplied state (cursors + tombstones + reconcile
 * stubs), then returns the delta + updated cursors for the client to persist into
 * its OPFS store. The server keeps NOTHING: the mail tables don't even exist on
 * the server disk DB (it carries only the durable accounts/avatar tables), so the
 * engine can only ever run against this throwaway :memory: DB, which is discarded
 * when the request ends.
 *
 * Round-trip: POST {} → full initial batch + returned syncState. POST that
 * syncState back → newCount collapses to ~0 (only genuinely new mail). Credentials
 * are supplied by the browser per request (`client.creds`), never stored.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;
  // Sync opens IMAP and runs the engine; throttle per account so one client can't
  // pile up concurrent sync jobs (it's coalesced client-side, so this never bites).
  const limited = accountRateLimit(account.id, "relay-sync", { limit: 60, windowMs: 60_000 });
  if (limited) return limited;

  const client: ClientState = await req.json().catch(() => ({}));
  // Cap the client-supplied arrays before we loop over them: a hostile/buggy
  // client could otherwise ship millions of stubs/tombstones and pin a CPU core
  // building the :memory: DB. The real client sends ≤400 stubs + a bounded cursor
  // set, so these ceilings never bite a legitimate request.
  if (Array.isArray(client.stubs)) client.stubs = client.stubs.slice(0, 5_000);
  if (Array.isArray(client.threadStubs)) client.threadStubs = client.threadStubs.slice(0, 5_000);
  if (Array.isArray(client.tombstones)) client.tombstones = client.tombstones.slice(0, 100_000);
  if (Array.isArray(client.syncState)) client.syncState = client.syncState.slice(0, 500);
  const resolved = relayAccount(account, client.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  const mem = createMemoryDb();
  try {
    // The engine inserts contacts/threads/messages that FK-reference accounts(id),
    // so the account row must exist in the in-RAM DB. (Creds still come from the
    // `account` object via getImapAuth, not from this row.)
    hydrateAccountRow(mem, acct);
    // The actual hydration: cursors make sync incremental; tombstones prevent
    // resurrecting locally-deleted mail. Empty on the first ever call.
    hydrateSyncState(mem, account, client.syncState ?? []);
    hydrateTombstones(mem, account, client.tombstones ?? []);
    // Reconcile stubs: the client's recent message rows (no body). With these in
    // RAM, reconcileMailbox can compare server flags against them and detect
    // expunges — so flag changes and deletions sync, not just new mail.
    const stubs = client.stubs ?? [];
    hydrateStubs(mem, account, stubs);
    // Thread identity rows, so getThreadByKey/getThreadByGmThrid can find an existing
    // conversation and re-file a drifted reply into it (instead of forging a new
    // "Re: …" thread). Keyed by the client's own stable thread id, so a redirected
    // message carries that id straight back. We track which ids were hydrated so the
    // delta below SHIPS ONLY GENUINELY-NEW threads — never re-shipping these stubs.
    const hydratedThreadIds = hydrateThreadStubs(mem, account, client.threadStubs ?? []);

    // Snapshot the stubs' flag state BEFORE sync, keyed by natural key, so we can
    // diff afterwards and ship only what actually changed.
    const before = new Map<
      string,
      {
        seen: number;
        flagged: number;
        in_inbox: number;
        read_receipt_at: number | null;
        send_state: string | null;
        bounce_reason: string | null;
      }
    >();
    for (const s of stubs) {
      before.set(msgKey(s), {
        seen: Number(s.seen ?? 1),
        flagged: Number(s.flagged ?? 0),
        in_inbox: Number(s.in_inbox ?? 1),
        read_receipt_at: s.read_receipt_at == null ? null : Number(s.read_receipt_at),
        send_state: s.send_state == null ? null : String(s.send_state),
        bounce_reason: s.bounce_reason == null ? null : String(s.bounce_reason),
      });
    }

    // older → backfill older history; search → IMAP SEARCH+import; else new mail.
    const result = await runWithDb(mem, () =>
      client.mode === "older"
        ? backfillAccount(acct)
        : client.mode === "search"
          ? searchAndImport(acct, client.query ?? "", client.max ?? 40).then((r) => ({
              inserted: r.imported,
              done: false,
              more: r.more,
            }))
          : syncAccount(acct).then((n) => ({ inserted: n, done: false })),
    );
    const newCount = result.inserted;
    const backfillDone = result.done;
    const searchMore = (result as { more?: boolean }).more ?? false;

    // Stamp the server's persistent `last_sync_at`. The sync engine already called
    // markAccountSynced INSIDE runWithDb — but that hit the :memory: DB (which is
    // discarded on close), so the on-disk account row never learned the sync
    // happened. We're now OUTSIDE the runWithDb scope, so this targets diskDb. This
    // is a legitimate account fact (a timestamp, not anyone's mail), so persisting
    // it keeps the zero-state guarantee intact while making the admin board honest.
    markAccountSynced(account.id);

    const memCount = (table: string) =>
      (mem.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

    // What the client should persist for next time (the updated cursors).
    const syncState = mem
      .prepare(`SELECT * FROM sync_state`)
      .all() as SyncStateRow[];

    // The delta to ship to the browser store. The :memory: DB was hydrated only
    // with cursors/tombstones, so whatever rows it now holds ARE this run's delta.
    // (Attachments/blobs are omitted from the spike — bodies live on the message
    // rows, which is enough to render.)
    const all = (t: string) => mem.prepare(`SELECT * FROM ${t}`).all() as Row[];
    const accountRow = mem
      .prepare(
        `SELECT id, email, display_name, imap_host, imap_port, app_password_enc,
                auth_type, status, created_at, last_sync_at, prefs_json
           FROM accounts WHERE id = ?`,
      )
      .get(account.id);

    const contacts = all("contacts");
    // Only NEW threads belong in the delta. A hydrated thread stub the client already
    // owns is re-fetched into :memory: purely so the engine can re-file replies into
    // it; shipping it back would re-upsert (and with stale aggregates) every round.
    // The client recomputes aggregates for any thread its new messages touched, so an
    // existing thread that just gained a reply needs no row here — only its message.
    const threads = all("threads").filter((t) => !hydratedThreadIds.has(t.id as string));
    const present = all("messages");
    // Natural keys still present on the server after sync (anything in `before`
    // that's now MISSING was expunged → a deletion to propagate).
    const presentKeys = new Set(present.map(msgKey));
    // Re-key to deterministic ids so the client's store has stable identity across
    // syncs (account id is already stable — it's the real one).
    rekeyDelta(account.id, contacts, threads, present);

    // Split the present rows into NEW (full rows, with body) vs CHANGED-FLAGS
    // (a targeted update — never re-ship the body-less stub, which would wipe the
    // client's stored body). Unchanged stubs are skipped entirely.
    const newMessages: Row[] = [];
    const flagUpdates: FlagUpdate[] = [];
    for (const m of present) {
      const prev = before.get(msgKey(m));
      if (!prev) {
        newMessages.push(m);
        continue;
      }
      const seen = Number(m.seen ?? 1);
      const flagged = Number(m.flagged ?? 0);
      const in_inbox = Number(m.in_inbox ?? 1);
      const read_receipt_at = m.read_receipt_at == null ? null : Number(m.read_receipt_at);
      const send_state = m.send_state == null ? null : String(m.send_state);
      const bounce_reason = m.bounce_reason == null ? null : String(m.bounce_reason);
      if (
        seen !== prev.seen ||
        flagged !== prev.flagged ||
        in_inbox !== prev.in_inbox ||
        read_receipt_at !== prev.read_receipt_at ||
        send_state !== prev.send_state ||
        bounce_reason !== prev.bounce_reason
      ) {
        flagUpdates.push({
          id: m.id as string,
          seen,
          flagged,
          in_inbox,
          read_receipt_at,
          send_state,
          bounce_reason,
        });
      }
    }
    // Expunged: a stub the server no longer has. Re-key to the client's stable id.
    const deletes: string[] = [];
    for (const key of before.keys()) {
      if (!presentKeys.has(key)) deletes.push(stableId(account.id, "message", key));
    }

    return NextResponse.json({
      ok: true,
      newCount,
      backfillDone,
      more: searchMore,
      hydratedCursors: (client.syncState ?? []).length,
      hydratedStubs: stubs.length,
      changes: { new: newMessages.length, flags: flagUpdates.length, deletes: deletes.length },
      ram: {
        messages: memCount("messages"),
        threads: memCount("threads"),
        contacts: memCount("contacts"),
      },
      // Feed `syncState` back next time. Apply on the client: upsert delta rows,
      // apply flagUpdates as targeted UPDATEs, and DELETE the expunged ids.
      syncState,
      delta: { account: accountRow, contacts, threads, messages: newMessages },
      flagUpdates,
      deletes,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay spike נכשל: ${msg}` }, { status: 502 });
  } finally {
    // Close = the in-RAM DB (and everything the engine wrote) is gone. The whole
    // point: the server keeps nothing of the user's mail on disk.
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
      a.id,
      a.email,
      a.display_name,
      a.imap_host,
      a.imap_port,
      a.app_password_enc,
      a.auth_type,
      a.status,
      a.created_at,
      a.last_sync_at,
      a.prefs_json,
    );
}

/** Inject the client's per-mailbox UID cursors so the engine syncs incrementally
 *  (fetches highest_uid+1:* instead of a fresh initial batch). account_id is
 *  forced to the authenticated account — never trusted from the client payload.
 *
 *  Because we re-key every row to `a.id`, two client rows for the SAME mailbox
 *  under DIFFERENT account_ids (a stale cursor left from an earlier test account /
 *  a server-side id change — the same leftover the client self-heal guards against)
 *  would both collapse onto (a.id, mailbox) and trip the PRIMARY KEY. Dedupe by
 *  mailbox first, keeping the row that already belongs to this account, then the
 *  most-advanced cursor — so a stale row can never resurrect an old position. */
function hydrateSyncState(
  mem: Database.Database,
  a: AccountRow,
  rows: SyncStateRow[],
): void {
  const byMailbox = new Map<string, SyncStateRow>();
  for (const r of rows) {
    if (!r?.mailbox) continue;
    const cur = byMailbox.get(r.mailbox);
    if (!cur) {
      byMailbox.set(r.mailbox, r);
      continue;
    }
    // Prefer the row whose account_id already matches the authenticated account;
    // otherwise prefer the further-along cursor (higher highest_uid).
    const curMine = cur.account_id === a.id;
    const rMine = r.account_id === a.id;
    if ((rMine && !curMine) || (rMine === curMine && (r.highest_uid ?? 0) > (cur.highest_uid ?? 0))) {
      byMailbox.set(r.mailbox, r);
    }
  }

  const ins = mem.prepare(
    `INSERT INTO sync_state
       (account_id, mailbox, uid_validity, highest_uid, oldest_uid,
        fully_backfilled, last_sync_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of byMailbox.values()) {
    ins.run(
      a.id,
      r.mailbox,
      r.uid_validity ?? null,
      r.highest_uid ?? 0,
      r.oldest_uid ?? null,
      r.fully_backfilled ?? 0,
      r.last_sync_at ?? null,
    );
  }
}

/** Inject the client's recent message stubs (no body) so reconcileMailbox has
 *  rows to compare server flags against and to detect expunges. Only the columns
 *  reconcile reads are needed; thread/contact ids are the client's (FK is OFF in
 *  the :memory: DB, so missing parents are fine). */
function hydrateStubs(mem: Database.Database, a: AccountRow, stubs: Row[]): void {
  const ins = mem.prepare(
    `INSERT OR IGNORE INTO messages
       (id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id,
        date, direction, seen, flagged, in_inbox, read_receipt_at, send_state, bounce_reason,
        gm_thrid, has_body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  );
  for (const s of stubs) {
    if (s.imap_uid == null || !s.mailbox) continue;
    ins.run(
      String(s.id ?? crypto.randomUUID()),
      a.id,
      (s.thread_id as string) ?? "",
      (s.contact_id as string) ?? "",
      s.mailbox as string,
      Number(s.imap_uid),
      (s.message_id as string) ?? null,
      Number(s.date ?? 0),
      (s.direction as string) ?? "in",
      Number(s.seen ?? 1),
      Number(s.flagged ?? 0),
      Number(s.in_inbox ?? 1),
      // Hydrate the existing receipt time so a flag-only diff echoes it back (never
      // wiping it) and markReadReceipt's "read_receipt_at IS NULL" guard holds.
      s.read_receipt_at == null ? null : Number(s.read_receipt_at),
      // Same for delivery state, so markBounced has the real baseline and a
      // flag-only diff doesn't reset a sent message's 'bounced'/'sent' value.
      s.send_state == null ? null : String(s.send_state),
      // And the existing bounce reason, so a re-sync doesn't wipe it.
      s.bounce_reason == null ? null : String(s.bounce_reason),
      // Gmail thread id: lets getThreadByGmThrid re-file a reply into its existing
      // conversation even when its References/subject key drifted (Message-ID rewrite).
      s.gm_thrid == null ? null : String(s.gm_thrid),
    );
  }
}

/** Inject the client's recent thread identity rows (id + key + owner, no aggregates)
 *  so the sync engine can resolve an existing conversation via getThreadByKey /
 *  getThreadByGmThrid and re-file a drifted reply into it. Keyed by the client's own
 *  stable thread id, so a redirected message carries that id straight back to OPFS.
 *  account_id is forced to the authenticated account; FK is OFF in :memory:, so a
 *  thread whose owner contact isn't hydrated is fine. Returns the set of hydrated ids
 *  so the delta can ship only genuinely-new threads. */
function hydrateThreadStubs(
  mem: Database.Database,
  a: AccountRow,
  stubs: Row[],
): Set<string> {
  const ids = new Set<string>();
  const ins = mem.prepare(
    `INSERT OR IGNORE INTO threads (id, account_id, contact_id, thread_key, subject, gm_thrid)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const s of stubs) {
    if (!s.id || !s.thread_key) continue;
    const id = String(s.id);
    ins.run(
      id,
      a.id,
      (s.contact_id as string) ?? "",
      String(s.thread_key),
      s.subject == null ? null : String(s.subject),
      // The thread's Gmail THRID, so getThreadByGmThrid resolves the home thread by a
      // direct thread lookup — no dependency on a message stub being in the window.
      s.gm_thrid == null ? null : String(s.gm_thrid),
    );
    ids.add(id);
  }
  return ids;
}

/** Inject the "deleted for me" tombstones so a re-sync can't resurrect mail the
 *  user deleted locally (ingestEnvelope skips any Message-ID listed here). */
function hydrateTombstones(
  mem: Database.Database,
  a: AccountRow,
  messageIds: string[],
): void {
  const ins = mem.prepare(
    `INSERT OR IGNORE INTO deleted_messages (account_id, message_id, deleted_at)
     VALUES (?, ?, 0)`,
  );
  for (const id of messageIds) if (id) ins.run(a.id, id);
}
