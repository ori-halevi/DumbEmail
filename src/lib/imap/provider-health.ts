// Server-side per-PROVIDER circuit breaker for outbound IMAP + the operational
// health it exposes to the admin dashboard.
//
// Gmail (and other providers) throttle a CLIENT IP that opens too many connections /
// logins — and once flagged, even a single LOGIN can take 30s. The failure mode we
// hit: as the provider slowed, the app kept opening more connections, which deepened
// the throttle (a feedback loop) until nothing worked for ~a day.
//
// This breaker cuts that loop. It watches how long it takes to establish a connection
// (connect + LOGIN) to each provider HOST. After a couple of slow/failed connects it
// "opens" for that host: every further connection attempt fails FAST (served from the
// browser's OPFS cache instead) for a cooldown, so we stop hammering a throttled
// provider and give its IP a chance to cool. Keyed by host (e.g. imap.gmail.com) on
// purpose — the penalty is per-IP-per-provider, shared across all that provider's
// accounts, so one account's throttle should pause them all.
//
// All state is in-memory + per-process (like the rate limiter): operational only,
// never the user's mail, lost on restart — consistent with the zero-state model. The
// admin board reads it live (no persistence), so it shows "what's happening now".

// A connect+login slower than this is treated as a throttle signal (healthy Gmail
// logins are ~1s; we measured 30s when throttled).
const SLOW_CONNECT_MS = 6_000;
// "Getting slow but not yet tripped" — surfaces a WARNING to admins before it opens.
const WARN_CONNECT_MS = 3_000;
// Open the breaker after this many consecutive slow/failed connects.
const TRIP_AFTER = 2;
// Cooldown grows while the provider stays unhappy, capped.
const BASE_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 10 * 60_000;
// How many recent "interesting" events (slow/failed connect, or a trip) to retain for
// the admin board. Bounded so the buffer can't grow without limit.
const EVENT_BUFFER = 80;

export type ProviderStatus = "healthy" | "warning" | "throttled";

interface ProviderState {
  slowStreak: number;
  openUntil: number; // epoch ms; 0 = closed
  totalConnects: number;
  slowConnects: number;
  lastConnectMs: number;
  lastConnectAt: number; // epoch ms of the last connect attempt
  lastOk: boolean;
  trippedAt: number; // epoch ms the breaker last opened (0 = never)
}

export interface ProviderEvent {
  ts: number;
  host: string;
  kind: "slow" | "fail" | "trip";
  ms: number;
}

export interface ProviderSnapshot {
  host: string;
  status: ProviderStatus;
  slowStreak: number;
  openUntil: number;
  cooldownRemainingMs: number;
  totalConnects: number;
  slowConnects: number;
  lastConnectMs: number;
  lastConnectAt: number;
  trippedAt: number;
}

const byHost = new Map<string, ProviderState>();
const events: ProviderEvent[] = [];

function pushEvent(e: ProviderEvent): void {
  events.push(e);
  if (events.length > EVENT_BUFFER) events.splice(0, events.length - EVENT_BUFFER);
}

function fresh(): ProviderState {
  return {
    slowStreak: 0,
    openUntil: 0,
    totalConnects: 0,
    slowConnects: 0,
    lastConnectMs: 0,
    lastConnectAt: 0,
    lastOk: true,
    trippedAt: 0,
  };
}

/** Thrown by acquireClient when a provider's breaker is open. Carries a code so the
 *  relay routes/client can recognize it as a transient back-off (not a hard error). */
export class ProviderThrottledError extends Error {
  readonly code = "PROVIDER_THROTTLED";
  readonly retryAfterMs: number;
  constructor(host: string, retryAfterMs: number) {
    super(
      `החיבור ל-${host} מוגבל זמנית (השרת מאט כדי לא להחמיר חסימה אצל הספק). מנסה שוב בעוד ${Math.ceil(
        retryAfterMs / 1000,
      )} שניות.`,
    );
    this.retryAfterMs = retryAfterMs;
  }
}

/** Fail fast if the provider is in back-off. Call BEFORE opening a connection so a
 *  throttled provider isn't hit at all during its cooldown. */
export function assertProviderAvailable(host: string): void {
  const s = byHost.get(host);
  if (s && s.openUntil > Date.now()) {
    throw new ProviderThrottledError(host, s.openUntil - Date.now());
  }
}

/** Record how a connect+login went. A fast success closes the breaker; a slow or
 *  failed one counts toward opening it (with exponential cooldown). */
export function recordConnect(host: string, ms: number, ok: boolean): void {
  const now = Date.now();
  const s = byHost.get(host) ?? fresh();
  s.totalConnects += 1;
  s.lastConnectMs = ms;
  s.lastConnectAt = now;
  s.lastOk = ok;

  const slow = !ok || ms >= SLOW_CONNECT_MS;
  if (slow) {
    s.slowConnects += 1;
    s.slowStreak += 1;
    pushEvent({ ts: now, host, kind: ok ? "slow" : "fail", ms });
    if (s.slowStreak >= TRIP_AFTER) {
      const step = s.slowStreak - TRIP_AFTER; // 0, 1, 2, …
      s.openUntil = now + Math.min(BASE_COOLDOWN_MS * 2 ** step, MAX_COOLDOWN_MS);
      s.trippedAt = now;
      pushEvent({ ts: now, host, kind: "trip", ms });
      console.warn(
        `[perf] provider ${host} throttle backoff: streak=${s.slowStreak} cooldown=${
          s.openUntil - now
        }ms (lastConnect=${ms}ms ok=${ok})`,
      );
    }
  } else {
    s.slowStreak = 0;
    s.openUntil = 0;
  }
  byHost.set(host, s);
}

function statusOf(s: ProviderState, now: number): ProviderStatus {
  if (s.openUntil > now) return "throttled";
  // Warning if the breaker isn't open but the last connect was sluggish or a streak
  // is building — the early heads-up the admin board surfaces before it trips.
  if (s.slowStreak > 0 || (s.lastConnectAt && s.lastConnectMs >= WARN_CONNECT_MS)) return "warning";
  return "healthy";
}

/** Per-provider live snapshot for the admin board. */
export function providerSnapshots(): ProviderSnapshot[] {
  const now = Date.now();
  return [...byHost.entries()].map(([host, s]) => ({
    host,
    status: statusOf(s, now),
    slowStreak: s.slowStreak,
    openUntil: s.openUntil,
    cooldownRemainingMs: Math.max(0, s.openUntil - now),
    totalConnects: s.totalConnects,
    slowConnects: s.slowConnects,
    lastConnectMs: s.lastConnectMs,
    lastConnectAt: s.lastConnectAt,
    trippedAt: s.trippedAt,
  }));
}

/** Most-recent interesting events (slow/failed connects + trips), newest last. */
export function recentProviderEvents(limit = EVENT_BUFFER): ProviderEvent[] {
  return events.slice(-limit);
}

/** The worst current status across all providers — drives the admin dashboard's
 *  top-level health badge / alert. */
export function overallProviderStatus(): ProviderStatus {
  let worst: ProviderStatus = "healthy";
  const now = Date.now();
  for (const s of byHost.values()) {
    const st = statusOf(s, now);
    if (st === "throttled") return "throttled";
    if (st === "warning") worst = "warning";
  }
  return worst;
}
