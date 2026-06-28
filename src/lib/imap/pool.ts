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

interface IdleEntry {
  client: ImapFlow;
  lastUsed: number;
}

const idleByKey = new Map<string, IdleEntry[]>();
const MAX_IDLE_PER_KEY = 4; // cap warm sockets per account (Gmail allows ~15)
// Must stay below buildClient's 120s socketTimeout so we evict a connection before
// the socket inactivity-closes it (which would hand out a dead client).
const IDLE_TTL_MS = 60_000;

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
  const list = idleByKey.get(key);
  // Pop a warm one (synchronously, so concurrent acquirers never get the same
  // socket); skip any that died or aged out while idle.
  while (list && list.length) {
    const entry = list.pop()!;
    if (entry.client.usable && Date.now() - entry.lastUsed < IDLE_TTL_MS) {
      return { client: entry.client, key };
    }
    void shutdown(entry.client);
  }
  const client = buildClient(creds);
  await client.connect();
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
 *  reused — the next call simply reconnects. */
export async function withPooledClient<T>(
  account: AccountRow,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const { client, key } = await acquireClient(account);
  let healthy = true;
  try {
    return await fn(client);
  } catch (e) {
    healthy = false;
    throw e;
  } finally {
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
