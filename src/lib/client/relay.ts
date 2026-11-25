// One place that POSTs to a relay endpoint — automatically attaching the
// browser-held mailbox credentials so the server can run the IMAP/SMTP op without
// keeping the secret at rest. Every zero-state relay call goes through here.
"use client";

import { getCredsMap, credsReady } from "./creds";
import { getActiveAccountEmail } from "./active-account";
import { requestReauth } from "./reauth";
import { reportOffline, reportOnline } from "./connection";
import { ApiError } from "./errors";
import { toastError, toastsSuppressed, pushToast, dismissToast } from "./toast";

// Relay ops open real IMAP/SMTP connections, so they're slower than plain JSON
// calls. Bound them so a stalled upstream eventually rejects instead of leaving
// the UI spinner hanging forever (which the abort surfaces as an offline error).
const RELAY_TIMEOUT_MS = 90_000;

// First tier of the timeout: well before the hard abort, reassure the user a
// foreground call is still in flight and just slow (a throttled provider, a cold
// IMAP connection) — so the spinner doesn't read as "frozen". Suppressed for
// background ops (polls/drafts) the caller already handles silently.
const SLOW_WARN_MS = 25_000;

/** Arm a one-shot "still working, just slow" warning toast for a foreground relay
 *  call. Returns a disposer that cancels the timer and clears the toast if it fired
 *  — call it the moment the request settles (success OR error). */
function armSlowWarning(): () => void {
  if (toastsSuppressed()) return () => {};
  let toastId: number | null = null;
  const timer = setTimeout(() => {
    toastId = pushToast({ kind: "warning", message: "מתעדכן לאט… עוד רגע" });
  }, SLOW_WARN_MS);
  return () => {
    clearTimeout(timer);
    if (toastId !== null) dismissToast(toastId);
  };
}

/** Turn a non-2xx relay response into the classified ApiError to throw, after its
 *  side effects. AUTH_REQUIRED means THIS browser is missing the active mailbox's
 *  credentials — raise a targeted re-auth prompt for just that one account instead
 *  of a generic toast whose only action ("log out / log in") tempts a FULL logout
 *  that drops every account's creds. Falls back to a toast if we can't name the
 *  account; every other relay error stays a normal toast. */
function relayFailure(r: Response, data: unknown): ApiError {
  // Surface the REAL relay error as a classified ApiError (carries code/category
  // /retryAfter), so callers can branch and `withRetry` can honor it — instead of
  // a bare Error that classifies as "unknown".
  const err = ApiError.fromResponse(r, data);
  if (err.code === "AUTH_REQUIRED") {
    const email = getActiveAccountEmail();
    if (email) {
      requestReauth(email); // the re-auth sheet is the surface — don't also toast
      return err;
    }
  }
  toastError(err); // surface it app-wide (no-op when a caller opted out)
  return err;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function relayPost<T = any>(
  url: string,
  payload: Record<string, unknown>,
): Promise<T> {
  // On Android the credentials live in the Keystore and are read through the
  // native channel, which is asynchronous. This resolves instantly on the web
  // and after the one-time hydration there.
  await credsReady();
  const clearSlow = armSlowWarning();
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
  } finally {
    clearSlow();
  }
  reportOnline(); // got a response → the connection works
  // A non-2xx relay response carries an actionable `{ error }` (bad creds,
  // oversized body, IMAP/SMTP failure, rate limit). Surface that REAL message
  // instead of letting callers treat a falsy `ok` as a silent fallback — for a
  // zero-state account the server route can't help (it holds only a placeholder),
  // so a swallowed error would just collapse the screen into a confusing empty.
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw relayFailure(r, data);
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
  await credsReady(); // see relayPost
  const fd = new FormData();
  // creds travel inside the json part (same as relayPost adds them to the body).
  fd.append("json", JSON.stringify({ ...fields, creds: getCredsMap() }));
  for (const f of files) fd.append("file", f, f.name);
  const clearSlow = armSlowWarning();
  let r: Response;
  try {
    // No explicit content-type: the browser sets multipart/form-data + boundary.
    r = await fetch(url, { method: "POST", body: fd, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
  } catch (e) {
    reportOffline();
    throw e;
  } finally {
    clearSlow();
  }
  reportOnline();
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw relayFailure(r, data);
  return data;
}
