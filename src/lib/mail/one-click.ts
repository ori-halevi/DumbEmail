// RFC 8058 one-click unsubscribe. Server-side only: the POST runs on the relay,
// not in the browser, for three reasons —
//   1. the sender's endpoint has no CORS headers, so the browser can't call it;
//   2. the request would otherwise carry the user's IP and browser fingerprint
//      straight to a bulk sender, which is exactly what a person pressing
//      "leave" is trying to stop; and
//   3. a POST needs no page to open, so leaving a channel stays inside the app.
//
// The relay holds nothing: it makes one request and forgets (zero-state).

import { AppError } from "@/lib/errors/contract";
import { ONE_CLICK_BODY } from "./inspect";

const TIMEOUT_MS = 12_000;

// The URL comes from an email header — i.e. from a stranger. Refuse the obvious
// attempts to make our server knock on its own network's doors. (This is a
// backstop, not a full SSRF defence: we can't resolve DNS here, and the real
// perimeter is the deployment's egress rules.)
const PRIVATE_HOST =
  /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?)/i;

/**
 * Send the one-click unsubscribe request. `url` must be the `oneClick` target
 * from {@link parseListUnsubscribe} — i.e. an https URL the sender explicitly
 * licensed for this via List-Unsubscribe-Post.
 *
 * Redirects are deliberately NOT followed. A 3xx here is normally the sender
 * sending us on to a "you're unsubscribed" page, and the unsubscribe itself has
 * already been recorded by the time they answer; following would only hand a
 * header-supplied URL the power to redirect our server somewhere else.
 */
export async function postOneClickUnsubscribe(url: string): Promise<void> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new AppError("VALIDATION", { context: { url } });
  }
  if (target.protocol !== "https:" || PRIVATE_HOST.test(target.hostname)) {
    throw new AppError("VALIDATION", { context: { url } });
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: ONE_CLICK_BODY,
      redirect: "manual",
      signal: ctl.signal,
    });
  } catch (e) {
    if (ctl.signal.aborted) throw new AppError("TIMEOUT", { cause: e });
    throw new AppError("UPSTREAM", { cause: e, context: { host: target.hostname } });
  } finally {
    clearTimeout(timer);
  }

  // < 400 (including the redirect the sender answers with) = accepted. Anything
  // else means this sender didn't honour their own one-click promise, and the
  // caller falls back to the mailto / the link.
  if (res.status >= 400) {
    throw new AppError("UPSTREAM", {
      context: { host: target.hostname, status: res.status },
    });
  }
}
