// A tiny per-account async mutex. Serializes IMAP work for one mailbox so we
// never open several simultaneous logins for the same account (providers like
// Gmail throttle/refuse concurrent connections). Different accounts run freely.
const tails = new Map<string, Promise<unknown>>();

// Hard backstop on how long a SINGLE locked task may run before it's forced to
// reject and release the lock. Without it, one IMAP command that never settles —
// a Gmail SEARCH/FETCH that keeps the socket "active" with keepalives/partial
// responses so imapflow's INACTIVITY socketTimeout (120s) never fires — holds the
// lock forever. And because every later task for that account chains behind it,
// the WHOLE account's sync/open/send deadlocks until the process restarts (this
// is exactly what wedged one account's chat list while other accounts kept
// working: relay-spike just queued behind the stuck task and the client aborted at
// 90s, over and over). The timeout rejects the stuck task instead, so the next
// queued op — and the account — recovers on its own.
//
// Set ABOVE the IMAP socketTimeout (120s) so a genuinely slow-but-alive operation
// finishes or fails on its own first; this is a last-resort backstop for the wedge
// the socket timeout can't see, not a tighter deadline on normal work.
const LOCK_TASK_TIMEOUT_MS = 150_000;

// Run `fn`, but reject if it hasn't settled within LOCK_TASK_TIMEOUT_MS. The
// abandoned `fn` may keep running in the background (we can't abort a single
// in-flight IMAP command), but it owns its own pooled connection — withPooledClient
// shuts that down on settle — so the only cost is a brief connection overlap, which
// Gmail's ~15-connection ceiling easily absorbs. The point is that the LOCK is freed.
function withTaskTimeout<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `IMAP operation exceeded ${LOCK_TASK_TIMEOUT_MS}ms and was released (account ${accountId})`,
        ),
      );
    }, LOCK_TASK_TIMEOUT_MS);
    // unref so a pending backstop timer never keeps the process alive on its own.
    timer.unref?.();
    fn().then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(accountId) ?? Promise.resolve();
  // [perf] monitoring — logs ONLY when slow (below): how long a task WAITS for the
  // lock (queue depth/stacking) vs how long it RUNS. A long wait = a backlog building
  // (the early sign of a per-account stall); a long run = a slow IMAP op.
  const enqueuedAt = Date.now();
  const timed = (): Promise<T> => {
    const waited = Date.now() - enqueuedAt;
    const startedAt = Date.now();
    return withTaskTimeout(accountId, fn).finally(() => {
      const ran = Date.now() - startedAt;
      if (waited > 1500 || ran > 4000) {
        console.warn(`[perf] lock account=${accountId.slice(0, 8)} waited=${waited}ms ran=${ran}ms`);
      }
    });
  };
  // Queue behind whatever is already running, regardless of its outcome. Each task
  // is timeout-bounded (see withTaskTimeout) so a hung IMAP op can't wedge the chain.
  const run = prev.then(timed, timed);
  // The tail swallows errors so one failure doesn't poison the chain.
  const tail = run.then(
    () => {},
    () => {},
  );
  tails.set(accountId, tail);
  // Drop the entry once this is the last queued task (keeps the map small).
  tail.then(() => {
    if (tails.get(accountId) === tail) tails.delete(accountId);
  });
  return run;
}
