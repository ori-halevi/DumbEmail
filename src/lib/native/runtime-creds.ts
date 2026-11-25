// Mailbox credentials held by the in-app runtime, in memory, on Android only.
//
// WHY THE RUNTIME NEEDS THEM AT ALL. Everywhere else the page supplies
// credentials with each relay call, and the server keeps nothing — that is the
// load-bearing privacy property of the whole design and it does not change
// here. But background mail breaks the assumption underneath it: to notice new
// mail while nobody is looking at the screen, something has to be able to open
// an IMAP connection when no page is driving. The page cannot be that something
// — Android throttles a backgrounded WebView, and may stop it altogether.
//
// WHAT THIS IS NOT. It is not persistence. The values live in a module variable
// and nowhere else: not on disk, not in the database, not in a log. The durable
// copy stays in the Android Keystore (CredentialStore.java), and the shell
// pushes it here after the server starts. Kill the process and this is gone.
//
// This module exists only in the Android build's runtime. On the hosted server
// nothing ever calls the route that fills it, and the token below is unset, so
// the route refuses every request.
// Reuse the relay's own wire shape rather than a parallel type: these values
// go straight into `accountForRequest`, so any drift between the two would be a
// silent mismatch at exactly the wrong moment.
import type { ClientCreds } from "@/lib/imap/relay-creds";

let held: Record<string, ClientCreds> = {};

/** Replace the whole set. The shell pushes the full map, never a delta. */
export function setRuntimeCreds(map: Record<string, ClientCreds>): void {
  held = map ?? {};
}

/** The set, for the background worker. Empty until the shell has pushed. */
export function getRuntimeCreds(): Record<string, ClientCreds> {
  return held;
}

export function clearRuntimeCreds(): void {
  held = {};
}

/**
 * Is this request really from our own shell?
 *
 * Any app on the device can open a socket to 127.0.0.1 — Android does not
 * isolate loopback between apps. Everything with data behind it is already
 * protected by the session cookie, which another app has no way to obtain, but
 * this route has no session: it runs before anyone has signed in, and it exists
 * to RECEIVE credentials. Without a check, a hostile app could push its own
 * values in and quietly redirect the user's background sync.
 *
 * So the shell mints a random token at launch, hands it to the runtime through
 * the environment (which never leaves the process) and sends it with the push.
 * A caller that cannot produce it is not our shell.
 */
export function shellTokenValid(req: Request): boolean {
  const expected = process.env.DE_NATIVE_TOKEN ?? "";
  // Unset means "not the Android build" — refuse rather than accept everything.
  if (!expected) return false;
  const got = req.headers.get("x-de-native") ?? "";
  if (got.length !== expected.length) return false;
  // Constant-time-ish: compare every character regardless of the first mismatch,
  // so the reply time does not leak how much of a guess was right.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
