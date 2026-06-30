// A small, short-lived pool of authenticated IMAP connections, keyed by
// credentials. The dominant cost of every IMAP operation is the TLS connect +
// LOGIN (~0.9s), paid fresh on every relay call because connections were opened
// and logged out per request. Pooling keeps a warm, authenticated connection in
// memory for a short idle window, so back-to-back operations (open a thread, then
// fetch its attachments) reuse it instead of re-paying the handshake.
//
// Trade-off (accepted): a live authenticated connection + its credentials sit in
// RAM for up to IDLE_TTL_MS between uses — a small step back from "fully
// ephemeral". Nothing is written to disk; idle connections are swept + logged out.
//
// Concurrency: callers for one account are serialized by withAccountLock, but
// attachment fetches fan out (a few at once). acquireClient() hands each caller a
// DISTINCT connection — a popped idle one, or a fresh one when none is free — so
// two commands never share a socket (IMAP is one-command-at-a-time per connection).
import crypto from "node:crypto";
import type { ImapFlow } from "imapflow";
import type { AccountRow } from "../db/types";
import { getImapAuth } from "./auth";
import { buildClient, type ImapCreds } from "./client";
import { assertProviderAvailable, recordConnect } from "./provider-health";

interface IdleEntry {
  client: ImapFlow;
  lastUsed: number;
}

const idleByKey = new Map<string, IdleEntry[]>();
const MAX_IDLE_PER_KEY = 4; // cap warm sockets per account (Gmail allows ~15)
// How long a warm authenticated connection is kept for reuse between operations.
// Raised to ~4.5 min so back-to-back polls (and paced syncs) REUSE the connection
// instead of paying a fresh LOGIN each time — re-logins are what trip Gmail's per-IP
// throttle. Stays below buildClient's 300s socketTimeout so we evict a connection
// before the socket inactivity-closes it (which would hand out a dead client). The
// accepted trade-off (an authenticated connection + creds resident in RAM while idle)
// just lasts a few minutes longer than before.
const IDLE_TTL_MS = 270_000;

function credsFor(account: AccountRow): ImapCreds {
  const auth = getImapAuth(account);
  return {
    email: auth.user,
    password: auth.pass,
    accessToken: auth.accessToken,
    host: account.imap_host,
    port: account.imap_port,
    // 993 → implicit TLS; other ports → STARTTLS. Mirrors connectForAccount.
    secure: account.imap_port === 993,
  };
}

// Key by the exact connection identity. The secret is hashed so a plaintext app
// password never lives as a long-held Map key.
function keyFor(creds: ImapCreds): string {
  const secret = creds.accessToken ?? creds.password ?? "";
  const h = crypto.createHash("sha256").update(secret).digest("hex").slice(0, 16);
  return `${creds.host}:${creds.port}:${creds.email}:${h}`;
}

async function shutdown(client: ImapFlow): Promise<void> {
  try {
    await client.logout();
  } catch {
    try {
      client.close();
    } catch {
      /* already gone */
    }
  }
}

/** Borrow a connected, authenticated client — a warm idle one when available, else
 *  a fresh connect. ALWAYS pair with releaseClient (or use withPooledClient). */
export async function acquireClient(
  account: AccountRow,
): Promise<{ client: ImapFlow; key: string }> {
  const creds = credsFor(account);
  const key = keyFor(creds);
  // Fail fast (no socket opened) if this provider is in throttle back-off — and even
  // a warm reused connection is withheld, since the point is to send the provider
  // NOTHING during its cooldown so its per-IP penalty can ease.
  assertProviderAvailable(account.imap_host);
  const list = idleByKey.get(key);
  // Pop a warm one (synchronously, so concurrent acquirers never get the same
  // socket); skip any that died or aged out while idle. A reused connection pays no
  // LOGIN, so it doesn't feed the throttle and isn't recorded.
  while (list && list.length) {
    const entry = list.pop()!;
    if (entry.client.usable && Date.now() - entry.lastUsed < IDLE_TTL_MS) {
      return { client: entry.client, key };
    }
    void shutdown(entry.client);
  }
  // Fresh connect + LOGIN — the expensive, throttle-triggering op. Time it and feed
  // the provider breaker so a string of slow/failed connects opens the back-off.
  const client = buildClient(creds);
  const t0 = Date.now();
  try {
    await client.connect();
  } catch (e) {
    recordConnect(account.imap_host, Date.now() - t0, false);
    throw e;
  }
  recordConnect(account.imap_host, Date.now() - t0, true);
  return { client, key };
}

/** Return a client to the pool for reuse, or shut it down when unhealthy / full. */
export async function releaseClient(
  key: string,
  client: ImapFlow,
  healthy: boolean,
): Promise<void> {
  if (!healthy || !client.usable) {
    await shutdown(client);
    return;
  }
  const list = idleByKey.get(key) ?? [];
  if (list.length >= MAX_IDLE_PER_KEY) {
    await shutdown(client);
    return;
  }
  list.push({ client, lastUsed: Date.now() });
  idleByKey.set(key, list);
}

/** Run `fn` with a borrowed client, returning it to the pool afterward. An error
 *  marks the connection unhealthy (it may be mid-protocol) so it's dropped, not
 *  reused — the next call simply reconnects.
 *
 *  Pass the request's AbortSignal to release the work when the CLIENT disconnects
 *  (e.g. the browser's 90s relay timeout fired, or the user navigated away). On abort
 *  we force the socket closed so the in-flight IMAP command rejects promptly — freeing
 *  the per-account lock immediately instead of letting a now-orphaned op run on to the
 *  lock's 150s backstop while the caller that asked for it is already gone. */
export async function withPooledClient<T>(
  account: AccountRow,
  fn: (client: ImapFlow) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  // [perf] monitoring — logs ONLY when slow (below). A slow `acquire` means a fresh
  // connect/LOGIN dragged (the early warning that the provider is starting to throttle
  // the server's IP); a slow `total` with fast acquire points at the IMAP commands.
  const tAcquire = Date.now();
  const { client, key } = await acquireClient(account);
  const acquireMs = Date.now() - tAcquire;
  let healthy = true;
  const onAbort = () => {
    healthy = false; // a force-closed connection is mid-protocol — never pool it
    try {
      client.close();
    } catch {
      /* already gone */
    }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fn(client);
  } catch (e) {
    healthy = false;
    throw e;
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    const totalMs = Date.now() - tAcquire;
    if (acquireMs > 800 || totalMs > 3000) {
      console.warn(
        `[perf] pool account=${account.id.slice(0, 8)} acquire=${acquireMs}ms total=${totalMs}ms healthy=${healthy}`,
      );
    }
    await releaseClient(key, client, healthy);
  }
}

// Sweep idle connections past their TTL. unref so this never holds the process up.
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, list] of idleByKey) {
    const keep: IdleEntry[] = [];
    for (const e of list) {
      if (e.client.usable && now - e.lastUsed < IDLE_TTL_MS) keep.push(e);
      else void shutdown(e.client);
    }
    if (keep.length) idleByKey.set(key, keep);
    else idleByKey.delete(key);
  }
}, 30_000);
sweeper.unref?.();
