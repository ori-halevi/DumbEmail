// A tiny per-account async mutex. Serializes IMAP work for one mailbox so we
// never open several simultaneous logins for the same account (providers like
// Gmail throttle/refuse concurrent connections). Different accounts run freely.
const tails = new Map<string, Promise<unknown>>();

export function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(accountId) ?? Promise.resolve();
  // Queue behind whatever is already running, regardless of its outcome.
  const run = prev.then(fn, fn);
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
