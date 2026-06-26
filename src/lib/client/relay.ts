// One place that POSTs to a relay endpoint — automatically attaching the
// browser-held mailbox credentials so the server can run the IMAP/SMTP op without
// keeping the secret at rest. Every zero-state relay call goes through here.
"use client";

import { getCredsMap } from "./creds";
import { reportOffline, reportOnline } from "./connection";
import { ApiError } from "./errors";

// Relay ops open real IMAP/SMTP connections, so they're slower than plain JSON
// calls. Bound them so a stalled upstream eventually rejects instead of leaving
// the UI spinner hanging forever (which the abort surfaces as an offline error).
const RELAY_TIMEOUT_MS = 90_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function relayPost<T = any>(
  url: string,
  payload: Record<string, unknown>,
): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Ship the whole email→creds map; the relay picks the set matching the
      // authenticated active account (never trusts the client to say which).
      body: JSON.stringify({ ...payload, creds: getCredsMap() }),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
  } catch (e) {
    // Network-layer failure / timeout — flag it so the UI shows the offline
    // banner, then propagate so the real error surfaces (never swallowed).
    reportOffline();
    throw e;
  }
  reportOnline(); // got a response → the connection works
  // A non-2xx relay response carries an actionable `{ error }` (bad creds,
  // oversized body, IMAP/SMTP failure, rate limit). Surface that REAL message
  // instead of letting callers treat a falsy `ok` as a silent fallback — for a
  // zero-state account the server route can't help (it holds only a placeholder),
  // so a swallowed error would just collapse the screen into a confusing empty.
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) {
    // Surface the REAL relay error as a classified ApiError (carries code/category
    // /retryAfter), so callers can branch and `withRetry` can honor it — instead of
    // a bare Error that classifies as "unknown".
    throw ApiError.fromResponse(r, data);
  }
  return data;
}
