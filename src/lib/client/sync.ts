// The client sync controller — the reusable core of the zero-state loop:
// read this client's cursors/tombstones/stubs from OPFS → ask the stateless relay
// for the delta → persist new rows, apply flag updates, delete expunged, advance
// cursors. Screens call runClientSync() on load; the server keeps nothing.
"use client";

import { initClientDb, clientAll, clientExec, clientBatch, type BatchStep } from "./db/client-db";
import { getActiveAccountId } from "./db/reads";
import { relayPost } from "./relay";
import { recordSyncSuccess, recordSyncFailure, requestManualRetry } from "./sync-health";
import { getActiveAccountEmail, setActiveAccountEmail } from "./active-account";
import { syncLocalState } from "./state-sync";
import { THREAD_AGGREGATE_SET, CONTACT_AGGREGATE_SET } from "@/lib/db/aggregate-sql";

type Row = Record<string, unknown>;

interface FlagUpdate {
  id: string;
  seen: number;
  flagged: number;
  in_inbox: number;
  // Read-receipt time on a sent message (an incoming MDN confirmed it). Carried on
  // the same channel as flag changes since both are in-place updates to an existing
  // row. Echoes the unchanged value on a flag-only update, so it never wipes a
  // previously-recorded receipt.
  read_receipt_at: number | null;
  // Delivery state of a sent message ('sent' | 'bounced'): an incoming DSN can flip
  // it to 'bounced'. Same in-place-update channel; echoes the unchanged value.
  send_state: string | null;
  // The parsed bounce reason, set alongside the 'bounced' flip. Same channel.
  bounce_reason: string | null;
}

interface RelayResponse {
  ok: boolean;
  error?: string;
  newCount: number;
  backfillDone?: boolean;
  more?: boolean;
  changes: { new: number; flags: number; deletes: number };
  syncState: Row[];
  delta: { account: Row | null; contacts: Row[]; threads: Row[]; messages: Row[] };
  flagUpdates: FlagUpdate[];
  deletes: string[];
}

export interface SyncResult {
  newCount: number;
  // Of those, the ones that are actual MAIL FOR THE USER: incoming (not their own
  // copies out of Sent) and still unread in the mailbox itself. `newCount` counts
  // every row the round persisted — send five mails from Gmail, then open the app,
  // and it's five — so anything that announces "you've got mail" must use THIS
  // number instead (see the arrival flourish in ContactsScreen).
  unreadArrivals: number;
  changes: { new: number; flags: number; deletes: number };
  accountId: string | null;
  done: boolean; // backfill: true when no older history remains
}

// Steps that delete rows whose natural key matches an incoming row but whose id
// differs — i.e. stale leftovers from before deterministic ids. Chunked to stay
// under SQLite's parameter limit. Returns [] once the store is clean. Emitted as
// batch steps so they commit atomically alongside the upserts that supersede them.
function dedupeStaleSteps(
  table: string,
  keyCol: string,
  rows: Row[],
  accountId: string | null,
): BatchStep[] {
  if (!accountId) return [];
  const pairs = rows
    .map((r) => ({ key: r[keyCol], id: r.id }))
    .filter((p) => typeof p.key === "string" && p.key && typeof p.id === "string");
  const steps: BatchStep[] = [];
  for (let i = 0; i < pairs.length; i += 200) {
    const chunk = pairs.slice(i, i + 200);
    const keys = chunk.map((p) => p.key);
    const ids = chunk.map((p) => p.id);
    steps.push({
      sql: `DELETE FROM ${table} WHERE account_id = ? AND ${keyCol} IN (${keys
        .map(() => "?")
        .join(",")}) AND id NOT IN (${ids.map(() => "?").join(",")})`,
      params: [accountId, ...keys, ...ids],
    });
  }
  return steps;
}

interface AddrJson {
  address: string | null;
  name: string | null;
}
function parseAddrArray(json: unknown): AddrJson[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Recompute thread/contact AGGREGATES from the OPFS store — the single source of
// truth — for every thread/contact a delta touched. The relay CANNOT compute these
// correctly: it runs the engine against an ephemeral :memory: DB hydrated only with
// this round's new rows plus a bounded set of reconcile stubs, never a thread's full
// history. So it ships derived fields that are wrong: message_count=0 (→ the row is
// hidden, lists filter `message_count > 0`, yet search — which reads `messages`
// directly — still finds it), AND is_group=0 on real group threads (→ missing from
// the Groups tab). Both must be re-derived here from the actual stored messages.
//
// Run AFTER the main batch commits (so OPFS already holds the new messages), and in
// strict order: participants/is_group FIRST, then thread counts, then contact counts
// — recomputeContact scopes to is_group=0, so it must see the corrected is_group.
// Mirrors recomputeThread / recomputeThreadParticipants / recomputeContact in
// db/queries.ts.
async function recomputeAggregates(
  delta: {
    contacts: Row[];
    threads: Row[];
    messages: Row[];
  },
  // Threads a re-filed message is LEAVING this round (its thread_id changed). The
  // relay only ships the DESTINATION thread in the delta, never the one a message
  // moved away from — so without recomputing them here the abandoned thread keeps a
  // stale message_count and lingers as an empty "ghost" topic in the list (it
  // survives the `message_count > 0` filter yet opens empty). See
  // sourceThreadsToRecompute. Mostly empty in steady state.
  extraThreadIds: string[] = [],
): Promise<void> {
  const ids = (rows: Row[], col: string) =>
    rows.map((r) => r[col]).filter((v): v is string => typeof v === "string" && !!v);
  const threadIds = [
    ...new Set([...ids(delta.threads, "id"), ...ids(delta.messages, "thread_id"), ...extraThreadIds]),
  ];
  const contactIdSet = new Set<string>([
    ...ids(delta.contacts, "id"),
    ...ids(delta.messages, "contact_id"),
  ]);
  // A re-filed message can leave a thread owned by a DIFFERENT contact; recompute
  // those owners too so their 1:1 aggregates (count/snippet/unread) stay correct.
  if (extraThreadIds.length) {
    const ph = extraThreadIds.map(() => "?").join(", ");
    const owners = await clientAll<{ contact_id: string | null }>(
      `SELECT DISTINCT contact_id FROM threads WHERE id IN (${ph})`,
      extraThreadIds,
    );
    for (const o of owners) if (o.contact_id) contactIdSet.add(o.contact_id);
  }
  const contactIds = [...contactIdSet];
  if (!threadIds.length && !contactIds.length) return;

  const self = (getActiveAccountEmail() ?? "").trim().toLowerCase();
  const steps: BatchStep[] = [];

  // Per-thread: participants + is_group derived in JS (parses to_json/cc_json and
  // excludes the account's own address, exactly like recomputeThreadParticipants),
  // plus the count/snippet/recency fields via SQL subqueries over the full thread.
  for (const tid of threadIds) {
    const msgs = await clientAll<{
      from_email: string | null;
      from_name: string | null;
      to_json: string | null;
      cc_json: string | null;
    }>(`SELECT from_email, from_name, to_json, cc_json FROM messages WHERE thread_id = ?`, [tid]);
    const people = new Map<string, AddrJson>();
    const add = (address: string | null | undefined, name: string | null | undefined) => {
      const a = (address ?? "").trim().toLowerCase();
      if (!a || a === self) return;
      const nm = (name ?? "").trim() || null;
      const ex = people.get(a);
      if (!ex) people.set(a, { address: a, name: nm });
      else if (!ex.name && nm) ex.name = nm;
    };
    for (const m of msgs) {
      add(m.from_email, m.from_name);
      for (const x of parseAddrArray(m.to_json)) add(x.address, x.name);
      for (const x of parseAddrArray(m.cc_json)) add(x.address, x.name);
    }
    const participants = [...people.values()];
    steps.push({
      sql: `UPDATE threads SET
         participants_json = ?,
         is_group          = ?,${THREAD_AGGREGATE_SET}
       WHERE id = ?`,
      params: [
        participants.length ? JSON.stringify(participants) : null,
        participants.length >= 2 ? 1 : 0,
        tid,
      ],
    });
  }

  // Per-contact: 1:1 aggregates, scoped to is_group=0 (now correct after the loop).
  if (contactIds.length) {
    const ph = contactIds.map(() => "?").join(", ");
    steps.push({
      sql: `UPDATE contacts SET ${CONTACT_AGGREGATE_SET}
       WHERE id IN (${ph})`,
      params: contactIds,
    });
  }

  if (steps.length) await clientBatch(steps);
}

// Look at the messages this round is about to upsert and find every thread they're
// currently filed under in OPFS whose id DIFFERS from the incoming thread_id — i.e.
// a message being re-filed into a different thread (its key drifted, or a gm_thrid
// redirect that missed an earlier incremental round now merges it). Those leaving
// threads must be recomputed (their message_count drops, often to 0) or they linger
// as empty "ghost" topics. MUST be called BEFORE the upsert commits, while the old
// thread_id is still in the store. Returns the distinct source thread ids.
async function sourceThreadsToRecompute(messages: Row[]): Promise<string[]> {
  const pairs = messages
    .map((m) => ({ id: m.id, threadId: m.thread_id }))
    .filter(
      (p): p is { id: string; threadId: string } =>
        typeof p.id === "string" && !!p.id && typeof p.threadId === "string" && !!p.threadId,
    );
  if (!pairs.length) return [];
  const out = new Set<string>();
  for (let i = 0; i < pairs.length; i += 200) {
    const chunk = pairs.slice(i, i + 200);
    const newById = new Map(chunk.map((p) => [p.id, p.threadId]));
    const rows = await clientAll<{ id: string; thread_id: string | null }>(
      `SELECT id, thread_id FROM messages WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk.map((p) => p.id),
    );
    for (const r of rows) {
      const dest = newById.get(r.id);
      if (r.thread_id && dest && r.thread_id !== dest) out.add(r.thread_id);
    }
  }
  return [...out];
}

// Count the messages in this delta that are genuinely NEW to the store, came FROM
// someone else, and are still unread — mail the user hasn't seen anywhere, in this
// app or any other client. MUST run BEFORE the upsert commits: afterwards every row
// "already exists" and the count collapses to zero.
async function countUnreadArrivals(messages: Row[]): Promise<number> {
  const ids = messages
    .filter((m) => m.direction === "in" && Number(m.seen ?? 0) === 0)
    .map((m) => m.id)
    .filter((id): id is string => typeof id === "string" && !!id);
  if (!ids.length) return 0;
  let known = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await clientAll<{ n: number }>(
      `SELECT COUNT(*) AS n FROM messages WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    known += Number(rows[0]?.n ?? 0);
  }
  return Math.max(0, ids.length - known);
}

// A single in-flight sync, shared by all callers. Two overlapping syncs (a manual
// refresh while the first-load bootstrap is still running, contacts+groups loading
// together, a double-tap) would otherwise read the same cursors, both POST, and
// interleave their writes — racing the sync_state prune and re-fetching the same
// mail twice. Coalescing them into one round is correct AND cheaper.
let syncInFlight: Promise<SyncResult> | null = null;

// Serialize EVERY sync-family operation (new sync / backfill / remote search), not
// just the coalesced new syncs. A backfill advances oldest_uid while a new sync
// advances highest_uid, and both read-then-write the SAME sync_state row; running
// them concurrently lets the slower one's clientUpsert overwrite the faster one's
// cursor with its stale value → the next round re-fetches an already-synced UID
// range. Chaining them end-to-end removes that read-modify-write race entirely.
let opChain: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = opChain.then(fn, fn); // run regardless of the previous op's outcome
  opChain = run.then(
    () => {},
    () => {},
  );
  return run;
}

/** Run one full sync round against the stateless relay and persist into OPFS.
 *  Concurrent calls share the single in-flight round. */
export function runClientSync(): Promise<SyncResult> {
  if (!syncInFlight) {
    // Feed every new-mail round into the client circuit breaker: a clean round clears
    // the breaker, a failure counts toward backing off the poll + an honest status.
    // (Re-throw so callers still see the real error — the breaker only observes.)
    const startedAt = Date.now();
    syncInFlight = enqueue(() => doClientSync("new"))
      .then(
        (r) => {
          // Pass total wall-clock so a slow (throttled) round paces the next poll.
          recordSyncSuccess(Date.now() - startedAt);
          return r;
        },
        (e) => {
          recordSyncFailure(e);
          throw e;
        },
      )
      .finally(() => {
        syncInFlight = null;
      });
  }
  return syncInFlight;
}

async function doClientSync(mode: "new" | "older" = "new"): Promise<SyncResult> {
  await initClientDb();

  // EVERY upload below must be scoped to the ACTIVE account. The relay is
  // authenticated as that one mailbox and BLINDLY re-keys whatever cursors/stubs we
  // send onto it (hydrateSyncState forces account_id = the active account). So
  // shipping a SIBLING account's cursors makes the relay believe the active mailbox
  // is already synced up to the sibling's UID positions → it fetches highest_uid+1:*
  // → finds nothing → returns an empty delta → the account renders permanently
  // blank. (That's the "added a second account but it's empty" bug.) When the active
  // mailbox isn't in OPFS yet (a freshly added/switched account → null), we upload
  // NOTHING, so the relay does a clean full initial sync of it.
  const accountId = await getActiveAccountId();

  // Self-heal an INCONSISTENT store before we sync, SCOPED to the active account. If
  // it holds advanced cursors (highest_uid > 0) yet ZERO messages, it lost its mail
  // without losing its place — a partial wipe, a first-persist that failed mid-way,
  // or a cursor that ran past mail which never landed. Left as-is the relay would
  // sync INCREMENTALLY from those cursors, find nothing, and the mailbox stays
  // permanently empty with no error. Dropping THIS account's cursors forces a full
  // re-fetch. The highest_uid>0 guard means a genuinely empty (freshly-synced)
  // mailbox isn't re-scanned every poll; the account scope means one account's empty
  // state can never wipe another's cursors.
  if (accountId) {
    const [{ n: msgCount }] = await clientAll<{ n: number }>(
      `SELECT COUNT(*) AS n FROM messages WHERE account_id = ?`,
      [accountId],
    );
    const [{ n: advancedCursors }] = await clientAll<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sync_state WHERE account_id = ? AND highest_uid > 0`,
      [accountId],
    );
    if (msgCount === 0 && advancedCursors > 0) {
      await clientExec(`DELETE FROM sync_state WHERE account_id = ?`, [accountId]);
    }
  }

  // What THIS account already knows — scoped, never the whole store (see above).
  const syncState = accountId
    ? await clientAll(`SELECT * FROM sync_state WHERE account_id = ?`, [accountId])
    : [];
  const tombRows = accountId
    ? await clientAll<{ message_id: string }>(
        `SELECT message_id FROM deleted_messages WHERE account_id = ?`,
        [accountId],
      )
    : [];
  const tombstones = tombRows.map((r) => r.message_id);
  // Recent stubs (no body) so the relay's reconcile can sync flag changes + expunges.
  // gm_thrid rides along so the relay can re-file a reply into its existing Gmail
  // conversation (getThreadByGmThrid) even when the key drifted — see threadStubs.
  const stubs = accountId
    ? await clientAll(
        `SELECT id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id,
                date, direction, seen, flagged, in_inbox, read_receipt_at, send_state, bounce_reason,
                gm_thrid
           FROM messages WHERE account_id = ? ORDER BY COALESCE(internal_date, date) DESC LIMIT 400`,
        [accountId],
      )
    : [];
  // Thread identity stubs (id + key + owner, no aggregates). Without these the relay's
  // :memory: threads table is EMPTY, so getThreadByKey/getThreadByGmThrid always miss
  // and a reply whose key drifted — classically Gmail rewriting the SENDER's
  // Message-ID, so the recipient's reply References the rewritten id, not our local
  // one — gets filed as a brand-new "Re: …" thread instead of joining its home
  // conversation. Hydrating these lets the relay redirect it into the right thread.
  const threadStubs = accountId
    ? await clientAll(
        `SELECT id, account_id, contact_id, thread_key, subject, gm_thrid
           FROM threads WHERE account_id = ?
           ORDER BY (last_message_at IS NULL), last_message_at DESC LIMIT 600`,
        [accountId],
      )
    : [];

  const resp: RelayResponse = await relayPost("/api/sync/relay-spike", {
    syncState,
    tombstones,
    stubs,
    threadStubs,
    mode,
  });
  if (!resp.ok) throw new Error(resp.error ?? "relay error");

  // Persist the WHOLE delta in ONE transaction (rows + flags + expunges + cursors).
  // The relay returns an all-or-nothing delta; the client must mirror that. Under the
  // old statement-by-statement persist, a failure mid-way (worker crash, OPFS quota,
  // RPC timeout) left the store inconsistent — e.g. new messages written but cursors
  // not advanced (→ full re-fetch next round), or cursors advanced but an expunge not
  // applied (→ deleted mail resurrects). Building one batch commits everything or
  // nothing. Order is preserved within the transaction, so later steps see earlier
  // ones (e.g. the orphan-cursor purge runs after the accounts upsert).
  const accId = resp.delta.account ? String((resp.delta.account as { id: string }).id) : null;
  const steps: BatchStep[] = [];

  if (resp.delta.account) {
    const acc = resp.delta.account as { id: string; email: string };
    // Self-heal: drop any stale account row that has this email under a DIFFERENT
    // id (leftover from earlier test runs / a server-side id change) — otherwise
    // the ON CONFLICT(id) upsert hits the UNIQUE(email) constraint.
    steps.push({ sql: `DELETE FROM accounts WHERE email = ? AND id != ?`, params: [acc.email, acc.id] });
    steps.push({ upsert: "accounts", rows: [resp.delta.account] });
  }
  // Purge ORPHANED cursors: sync_state rows whose account no longer exists in the
  // local accounts table — a leftover from an earlier test account or a server-side
  // id change (the same stale row the self-heal above just dropped from `accounts`).
  // The relay re-keys every supplied cursor onto the authenticated account, so two
  // such rows for one mailbox under different (old) ids would collide on its PK and
  // 502 the sync; clearing them here stops us from re-shipping them every round.
  // Scoped by orphan-hood (account_id absent from `accounts`), so cursors belonging
  // to other VALID accounts are never touched. (Runs after the accounts upsert in
  // the same transaction, so the fresh account row already counts as existing.)
  steps.push({ sql: `DELETE FROM sync_state WHERE account_id NOT IN (SELECT id FROM accounts)` });
  // Purge ORPHANED mail data: rows under an account_id that no longer exists in
  // `accounts` — what's left behind when the server re-issues a NEW id for the same
  // mailbox (account deleted + re-created, the "deleteAccount" flow). Without this,
  // the old id's threads/messages/contacts linger forever as invisible junk (every
  // read is scoped to the active account id, so they never render but still consume
  // OPFS space and confuse diagnostics). Only purge when THIS round carried an
  // account (accId set) — so `accounts` is guaranteed non-empty and we never wipe a
  // valid store during a transient empty-accounts window. Scoped by orphan-hood, so
  // a second VALID account's rows are untouched. Mail tables + their local-state
  // siblings, FK-free (the client runs FK OFF), so order doesn't matter.
  if (accId) {
    for (const tbl of [
      "messages",
      "threads",
      "contacts",
      "contact_state",
      "thread_state",
      "attachments",
      "drafts",
      "deleted_messages",
    ]) {
      steps.push({ sql: `DELETE FROM ${tbl} WHERE account_id NOT IN (SELECT id FROM accounts)` });
    }
  }
  // Same self-heal for the other tables: clear any pre-stable-id-scheme rows that
  // share a natural key (email / thread_key / message_id) with an incoming row but
  // carry a different (old random) id, which would trip their UNIQUE constraints.
  steps.push(...dedupeStaleSteps("contacts", "email", resp.delta.contacts, accId));
  steps.push(...dedupeStaleSteps("threads", "thread_key", resp.delta.threads, accId));
  steps.push(...dedupeStaleSteps("messages", "message_id", resp.delta.messages, accId));

  steps.push({ upsert: "contacts", rows: resp.delta.contacts });
  steps.push({ upsert: "threads", rows: resp.delta.threads });
  steps.push({ upsert: "messages", rows: resp.delta.messages });
  // Scope these writes by account_id too — every other write in this file upholds
  // the invariant "one account's sync never touches another's rows". The stable id
  // (sha1(accountId+…)) should make ids globally unique, but a hash collision or a
  // mis-keyed relay row must not be able to clobber/delete a sibling account's
  // message. When accId is unknown (no account delta) fall back to id-only.
  for (const f of resp.flagUpdates) {
    steps.push({
      sql: accId
        ? `UPDATE messages SET seen = ?, flagged = ?, in_inbox = ?, read_receipt_at = ?, send_state = ?, bounce_reason = ? WHERE id = ? AND account_id = ?`
        : `UPDATE messages SET seen = ?, flagged = ?, in_inbox = ?, read_receipt_at = ?, send_state = ?, bounce_reason = ? WHERE id = ?`,
      params: accId
        ? [f.seen, f.flagged, f.in_inbox, f.read_receipt_at ?? null, f.send_state ?? null, f.bounce_reason ?? null, f.id, accId]
        : [f.seen, f.flagged, f.in_inbox, f.read_receipt_at ?? null, f.send_state ?? null, f.bounce_reason ?? null, f.id],
    });
  }
  // A flagUpdate that flips `seen` (e.g. a message read/unread on another device)
  // changes the per-message flag but NOT the thread/contact unread_count aggregate
  // the lists render from — the relay delta only carries rows touched by NEW mail.
  // Recompute the badge for exactly the threads/contacts whose messages just
  // changed, mirroring recomputeThread/recomputeContact (contact = 1:1 only).
  if (resp.flagUpdates.length) {
    const ids = resp.flagUpdates.map((f) => f.id);
    const ph = ids.map(() => "?").join(", ");
    steps.push({
      sql: `UPDATE threads SET unread_count =
         (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND seen = 0)
       WHERE id IN (SELECT DISTINCT thread_id FROM messages WHERE id IN (${ph}))`,
      params: ids,
    });
    steps.push({
      sql: `UPDATE contacts SET unread_count =
         (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
            WHERE m.contact_id = contacts.id AND t.is_group = 0 AND m.seen = 0)
       WHERE id IN (SELECT DISTINCT contact_id FROM messages WHERE id IN (${ph}))`,
      params: ids,
    });
  }
  if (resp.deletes.length) {
    const ph = resp.deletes.map(() => "?").join(", ");
    steps.push({
      sql: accId
        ? `DELETE FROM messages WHERE id IN (${ph}) AND account_id = ?`
        : `DELETE FROM messages WHERE id IN (${ph})`,
      params: accId ? [...resp.deletes, accId] : resp.deletes,
    });
  }

  // Advance cursors WITHOUT a destructive "wipe then refill": upsert the fresh
  // rows first (no window where the cursors are gone — a crash mid-swap would
  // otherwise force a full re-sync), then prune only THIS account's stale
  // mailboxes. The old `DELETE FROM sync_state` also wiped EVERY account's
  // cursors, so syncing account A reset account B — scope the prune to accId.
  if (resp.syncState.length) {
    steps.push({ upsert: "sync_state", rows: resp.syncState });
    if (accId) {
      const mailboxes = resp.syncState
        .map((r) => r.mailbox)
        .filter((m): m is string => typeof m === "string" && !!m);
      const ph = mailboxes.map(() => "?").join(", ");
      steps.push({
        sql: `DELETE FROM sync_state WHERE account_id = ? AND mailbox NOT IN (${ph})`,
        params: [accId, ...mailboxes],
      });
    }
  } else if (accId) {
    // The server returned no cursors for this account — clear only its rows.
    steps.push({ sql: `DELETE FROM sync_state WHERE account_id = ?`, params: [accId] });
  }

  // Capture (BEFORE the upsert commits) the threads any incoming message is leaving,
  // so they're recomputed below and don't linger as empty ghost topics.
  const movedFromThreadIds = await sourceThreadsToRecompute(resp.delta.messages);
  // Same timing constraint — "is this row new to us?" is only answerable before the
  // upsert lands.
  const unreadArrivals = await countUnreadArrivals(resp.delta.messages);
  // Same for the threads the expunged messages are deleted FROM — captured before
  // the delete commits (afterwards the rows are gone). Without this their
  // count/snippet/last_message_at keep describing a message that no longer exists.
  const deletedFromThreadIds = resp.deletes.length
    ? (
        await clientAll<{ thread_id: string | null }>(
          `SELECT DISTINCT thread_id FROM messages WHERE id IN (${resp.deletes.map(() => "?").join(", ")})`,
          resp.deletes,
        )
      )
        .map((r) => r.thread_id)
        .filter((v): v is string => !!v)
    : [];

  await clientBatch(steps);

  // Re-derive thread/contact aggregates (participants/is_group + counts) from the
  // now-persisted OPFS rows; the relay's values are computed over partial :memory:.
  // Also recompute the threads any message was re-filed away from (movedFromThreadIds)
  // or deleted from (deletedFromThreadIds).
  await recomputeAggregates(resp.delta, [...new Set([...movedFromThreadIds, ...deletedFromThreadIds])]);

  // Authoritative anchor for "which account is active": the relay is always
  // authenticated as the server session's active mailbox, so the account it just
  // returned IS that mailbox. Recorded AFTER the batch commits, so we never anchor to
  // an account whose rows failed to persist. Keeps currentAccountId() correct and
  // self-heals any drift in the eagerly-set value (login/switch/logout).
  if (resp.delta.account) {
    setActiveAccountEmail(String((resp.delta.account as { email: string }).email));
  }

  // Carry the 🟡 local layer — the names the user gave people, their pins, mutes
  // and deletions — to and from their own mailbox, and re-project it onto the
  // rows that just landed.
  //
  // AFTER the mail, deliberately: a decision about a conversation only has
  // somewhere to land once that conversation exists locally, so running this
  // second means a rename made on another device applies on the very sync that
  // first brings the thread in, rather than on the one after.
  //
  // Awaited but never allowed to throw: this layer is a convenience sitting
  // beside the mail, and must never be the reason a sync reports failure.
  try {
    await syncLocalState();
  } catch {
    /* next sync */
  }

  return {
    newCount: resp.newCount,
    unreadArrivals,
    changes: resp.changes,
    accountId: resp.delta.account ? String(resp.delta.account.id) : null,
    done: resp.backfillDone ?? false,
  };
}

/** User-driven "reconnect / reset sync": drop THIS account's UID cursors so the next
 *  round does a CLEAN full re-fetch instead of an incremental one — the escape hatch
 *  for a store that wedged into "advanced cursors but empty list" (the relay syncs
 *  from a stale position, finds nothing, and the mailbox looks permanently empty).
 *  Cached mail is kept (it's re-reconciled on the full pull), so this is far lighter
 *  than a full wipe. Also closes the circuit breaker so the attempt runs immediately.
 *  Mirrors the in-sync self-heal (doClientSync), but on explicit user demand. */
export async function reconnectSync(): Promise<SyncResult> {
  await initClientDb();
  const accountId = await getActiveAccountId();
  if (accountId) {
    await clientExec(`DELETE FROM sync_state WHERE account_id = ?`, [accountId]);
  }
  requestManualRetry();
  return runClientSync();
}

/** Remote IMAP search through the relay: import matches and persist the delta into
 *  OPFS (rows only — does NOT touch cursors, since search imports arbitrary UIDs).
 *  Returns how many were imported + whether more remain. */
export function searchRemoteClient(
  query: string,
  max = 40,
): Promise<{ imported: number; more: boolean }> {
  // Shares the sync chain: it writes the same contacts/threads/messages tables, so
  // it must not interleave with a sync round's upserts.
  return enqueue(() => doSearchRemoteClient(query, max));
}

async function doSearchRemoteClient(
  query: string,
  max: number,
): Promise<{ imported: number; more: boolean }> {
  await initClientDb();
  // Scope tombstones to the active account, same as doClientSync — the relay re-keys
  // onto the authenticated mailbox, so a sibling account's deletions must not ride
  // along. Null active account (not yet synced) → no tombstones.
  const accountId = await getActiveAccountId();
  const tombRows = accountId
    ? await clientAll<{ message_id: string }>(
        `SELECT message_id FROM deleted_messages WHERE account_id = ?`,
        [accountId],
      )
    : [];
  const resp: RelayResponse = await relayPost("/api/sync/relay-spike", {
    mode: "search",
    query,
    max,
    tombstones: tombRows.map((r) => r.message_id),
    syncState: [],
  });
  if (!resp.ok) throw new Error(resp.error ?? "search failed");
  // One transaction for the imported rows (search touches no cursors), same
  // all-or-nothing rationale as doClientSync's persist.
  const accId = resp.delta.account ? String((resp.delta.account as { id: string }).id) : null;
  const steps: BatchStep[] = [];
  if (resp.delta.account) {
    const acc = resp.delta.account as { id: string; email: string };
    steps.push({ sql: `DELETE FROM accounts WHERE email = ? AND id != ?`, params: [acc.email, acc.id] });
    steps.push({ upsert: "accounts", rows: [resp.delta.account] });
  }
  steps.push(...dedupeStaleSteps("contacts", "email", resp.delta.contacts, accId));
  steps.push(...dedupeStaleSteps("threads", "thread_key", resp.delta.threads, accId));
  steps.push(...dedupeStaleSteps("messages", "message_id", resp.delta.messages, accId));
  steps.push({ upsert: "contacts", rows: resp.delta.contacts });
  steps.push({ upsert: "threads", rows: resp.delta.threads });
  steps.push({ upsert: "messages", rows: resp.delta.messages });
  // Capture leaving threads before the upsert (search can re-file too), same as sync.
  const movedFromThreadIds = await sourceThreadsToRecompute(resp.delta.messages);
  await clientBatch(steps);
  // Same partial-:memory: caveat as a normal sync — re-derive aggregates from OPFS
  // so imported search hits aren't hidden by a 0 message_count / wrong is_group.
  await recomputeAggregates(resp.delta, movedFromThreadIds);
  // Same authoritative anchor as the new-mail sync above (the relay authed as the
  // active mailbox), recorded after the batch commits.
  if (resp.delta.account) {
    setActiveAccountEmail(String((resp.delta.account as { email: string }).email));
  }
  return { imported: resp.newCount, more: resp.more ?? false };
}

/** Load an older window of history (the "load older" action) through the relay —
 *  a backfill round, persisted the same way as a normal sync. Not coalesced with
 *  the new-mail sync (it's an explicit, separate operation). */
export function runClientBackfill(): Promise<SyncResult> {
  return enqueue(() => doClientSync("older"));
}
