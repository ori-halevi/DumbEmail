// One place that POSTs to a relay endpoint — automatically attaching the
// browser-held mailbox credentials so the server can run the IMAP/SMTP op without
// keeping the secret at rest. Every zero-state relay call goes through here.
"use client";

import { getCredsMap } from "./creds";
import { reportOffline, reportOnline } from "./connection";
import { ApiError } from "./errors";
import { toastError } from "./toast";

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
    const err = ApiError.fromResponse(r, data);
    toastError(err); // surface it app-wide (no-op when a caller opted out)
    throw err;
  }
  return data;
}

// Like relayPost, but for requests that carry file attachments. Sending the bytes
// as multipart/form-data parts (raw binary) instead of base64-in-JSON is ~33%
// smaller AND streamed, so a couple of real attachments don't blow the body-size
// guard or the JSON parser — base64-in-JSON turned ~12MB of files into a ~16MB
// request that bounced as a 400. The non-file fields ride along as one `json` part.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function relayPostForm<T = any>(
  url: string,
  fields: Record<string, unknown>,
  files: File[],
): Promise<T> {
  const fd = new FormData();
  // creds travel inside the json part (same as relayPost adds them to the body).
  fd.append("json", JSON.stringify({ ...fields, creds: getCredsMap() }));
  for (const f of files) fd.append("file", f, f.name);
  let r: Response;
  try {
    // No explicit content-type: the browser sets multipart/form-data + boundary.
    r = await fetch(url, { method: "POST", body: fd, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
  } catch (e) {
    reportOffline();
    throw e;
  }
  reportOnline();
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) {
    const err = ApiError.fromResponse(r, data);
    toastError(err);
    throw err;
  }
  return data;
}
