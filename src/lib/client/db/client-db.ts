// Main-thread handle to the OPFS SQLite worker. Promisifies the worker's RPC so
// callers just `await clientAll(sql, params)`. One worker (one DB connection) per
// tab; a SharedWorker comes later when multi-tab write coordination matters.
"use client";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
let initPromise: Promise<unknown> | null = null;

// A single worker op that neither replies nor fires onerror (a wedged WASM heap,
// a dropped message) would otherwise hang its caller — and through it the whole
// data layer — forever, with no recovery short of a reload. Arm a per-RPC
// deadline so a lost response rejects instead of hanging. Generous enough never
// to false-positive on a legitimately slow op (OPFS open retries ~1.5s; a large
// batch upsert): if we ever cross it, the worker is genuinely stuck.
const RPC_TIMEOUT_MS = 30_000;

// The OPFS SAHPool VFS is EXCLUSIVE per file: only one open access handle at a
// time. In dev, Fast Refresh re-runs this module and would spawn a SECOND worker
// while the first still holds the handle → "Access Handles cannot be created…".
// Pin the worker on globalThis so HMR (and any re-import) reuses the one worker
// instead of opening a colliding second connection. (True multi-tab is a separate
// limitation — same exclusivity across tabs.)
const globalForWorker = globalThis as unknown as { __dumbemailDbWorker?: Worker };

// A crashed/terminated worker resolves NOTHING — every in-flight rpc() would hang
// forever, and so would the cached initPromise. Reject all pending callers and
// drop the worker + init latch so the next call respawns a fresh worker instead
// of awaiting a dead one.
function resetWorker(reason: string): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  pending.clear();
  // Force-terminate the (possibly only wedged, not dead) worker before dropping
  // it. A wedged worker still holds the EXCLUSIVE SAHPool OPFS access handle, so
  // without terminate() the respawned worker's init() would hit "OPFS is locked"
  // and never recover — and a late message from the zombie could resolve a reused
  // pending id on the new worker. terminate() releases the handle and silences it.
  try {
    worker?.terminate();
  } catch {
    // best-effort
  }
  worker = null;
  globalForWorker.__dumbemailDbWorker = undefined;
  initPromise = null;
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker =
    globalForWorker.__dumbemailDbWorker ??
    new Worker(new URL("./sqlite.worker.ts", import.meta.url));
  globalForWorker.__dumbemailDbWorker = worker;
  // (Re)attach the handler to THIS module instance's pending map (after HMR the
  // worker is reused but the map/handler are fresh).
  worker.onmessage = (e: MessageEvent) => {
    const { id, ok, error, rows } = e.data as {
      id: number;
      ok: boolean;
      error?: string;
      rows?: unknown;
    };
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (ok) p.resolve(rows);
    else p.reject(new Error(error ?? "client DB error"));
  };
  // An uncaught worker error / undeliverable message means the worker is gone or
  // wedged — fail fast so callers see a rejection (and a retry can respawn) rather
  // than a permanent hang.
  worker.onerror = () => resetWorker("client DB worker crashed");
  worker.onmessageerror = () => resetWorker("client DB worker message error");
  return worker;
}

function rpc<T = unknown>(op: string, extra: Record<string, unknown> = {}): Promise<T> {
  const w = ensureWorker();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`client DB RPC timed out (${op})`));
    }, RPC_TIMEOUT_MS);
    pending.set(id, { resolve: resolve as Pending["resolve"], reject, timer });
    w.postMessage({ id, op, ...extra });
  });
}

/** Open (once) the OPFS DB and apply the schema. Idempotent — safe to await from
 *  many call sites; they all share the single in-flight init. */
export function initClientDb(): Promise<unknown> {
  // Clear the latch on failure (mirrors the worker's own init()) so a transient
  // open failure — e.g. another tab still releasing the exclusive OPFS handle —
  // can be retried by the next caller instead of caching a permanently-rejected
  // promise that wedges every future query until a full reload.
  if (!initPromise) {
    initPromise = rpc("init").catch((e) => {
      initPromise = null;
      throw e;
    });
  }
  return initPromise;
}

/** Run a write (INSERT/UPDATE/DELETE/DDL). */
export async function clientExec(sql: string, params: unknown[] = []): Promise<void> {
  await initClientDb();
  await rpc("exec", { sql, params });
}

/** One step of a `clientBatch` transaction: a raw statement, or an in-place upsert
 *  of rows into a table (same semantics as clientUpsert, but composed into the same
 *  transaction so a multi-table persist commits all-or-nothing). */
export type BatchStep =
  | { sql: string; params?: unknown[] }
  | { upsert: string; rows: Record<string, unknown>[] };

/** Run several writes in ONE transaction (all-or-nothing). Use for multi-step
 *  mutations that must not half-apply (e.g. delete a thread's messages + the thread
 *  row + its state together, or a full sync persist: rows + flags + cursors). */
export async function clientBatch(stmts: BatchStep[]): Promise<void> {
  await initClientDb();
  if (stmts.length === 0) return;
  await rpc("batch", { stmts });
}

/** Run a read, returning rows as objects. */
export async function clientAll<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await initClientDb();
  return rpc<T[]>("all", { sql, params });
}

/** Bulk in-place upsert (ON CONFLICT DO UPDATE) of rows into `table`. */
export async function clientUpsert(
  table: string,
  rows: Record<string, unknown>[],
): Promise<void> {
  await initClientDb();
  if (rows.length === 0) return;
  await rpc("upsert", { table, rows });
}

/** Empty every app table — full reset (spike, or a logout that fully signs out). */
export async function clientWipe(): Promise<void> {
  await initClientDb();
  await rpc("wipe");
}

/** Purge just ONE account's rows (its mail + local state + its accounts row),
 *  resolved by email, leaving every other signed-in account's data intact. Used by
 *  a single-account logout / "close account" when another mailbox stays signed in,
 *  so logging out of one on a shared device doesn't wipe a co-signed-in account's
 *  cache. avatar_cache is shared/public and intentionally left alone. */
export async function clientWipeAccount(email: string): Promise<void> {
  await initClientDb();
  await rpc("wipeAccount", { params: [email] });
}
