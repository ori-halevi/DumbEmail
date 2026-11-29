// Opening a link that leaves the app.
//
// WHY THIS EXISTS. In the native shell a mail body renders in a SANDBOXED
// iframe, and Android's WebView does not support multiple windows, so it turns
// `target="_blank"` into a navigation of the TOP frame — which the sandbox
// forbids, because `allow-top-navigation` is deliberately not set. Chromium
// logs "Unsafe attempt to initiate navigation... from frame with URL
// 'about:srcdoc'" and drops it. Nothing happens, no error reaches us, and to
// the user the link is simply dead. (Seen on the phone, 2026-11-26: the
// Unsubscribe link in a Hostinger mail.) `window.open` returns null in that
// same WebView for the same reason, which is why "leave channel" falling back
// to the sender's own page was silent too.
//
// So the page asks the SHELL, which opens a Custom Tab — a browser that floats
// OVER the app with a ✕ that comes back. Without it, Android hands the intent
// to Chrome, which loads the page INSIDE our own task and replaces DumbEmail.
//
// IT ANSWERS "DID IT OPEN", NOT "DID I ASK". The first version of this returned
// true as soon as the message was posted, which is the same false success it was
// written to remove, moved one layer down: Java has four ways to open nothing
// (a scheme it refuses, an unparseable Uri, no app for the scheme, and — the
// one no amount of hand-testing would find — Android 10+ refusing to start an
// activity because the app went to the background while `api.unsubscribe` was
// still in flight, which throws nothing and logs nothing of ours). So `open:`
// is a REQUEST now, and Java replies `open:ok` or `open:fail`.
"use client";

import { nativeRequest, hasNativeChannel } from "./native-channel";

/**
 * Schemes we are willing to hand to the system.
 *
 * An allow-list, NOT a block-list, and checked again in Java. The href can come
 * from an email, which is a stranger's HTML: `intent://` can start an arbitrary
 * component, `file://` reads the device, and a WebView's `javascript:` handling
 * is not something to bet a mailbox on.
 *
 * `tel:` and `sms:` are here because inside the sandbox they die exactly like
 * the rest — and a phone number in a signature block is the most ordinary
 * non-web link in Hebrew business mail. They are handovers to the dialer, not
 * an arbitrary component.
 */
const ALLOWED = new Set(["http:", "https:", "mailto:", "tel:", "sms:"]);

/** Long enough for a cold Custom Tab on a slow phone; short enough that a
 *  shell that never answers does not leave the caller waiting on a spinner. */
const REPLY_MS = 8000;

/** Does the page have to take over, because the browser cannot? True only in
 *  the Android shell. On the web an anchor still works, and the best thing we
 *  can do with a link click is nothing at all. */
export function needsShellToOpen(): boolean {
  return hasNativeChannel();
}

/** Would `openExternal` accept this URL? Lets a caller decide whether to
 *  swallow a click BEFORE the asynchronous answer arrives. */
export function canOpenExternal(url: string): boolean {
  try {
    return ALLOWED.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/**
 * WHERE the page should land.
 *
 * `"over"` is the default and the right answer for a link in a mail: a Custom
 * Tab floats over the app with a ✕ that comes straight back, so reading a
 * newsletter's link never costs you your place in the chat.
 *
 * `"browser"` is for a page the person has to WORK in, going back and forth to
 * us while they do it — Google's security settings, during the connect guide.
 * A Custom Tab is the wrong shape for that: it is a sheet over our app, not a
 * window of its own, so switching back to DumbEmail to re-read the next step
 * takes the page away, and returning starts it over. In the real browser the
 * page is a separate task in the recents list, and the two can be alternated
 * for as long as the job takes without either one losing its state.
 */
export type OpenStyle = "over" | "browser";

/**
 * Open `url` outside the app, and report whether it actually opened.
 *
 * False means nothing appeared — a refused scheme, no app that handles it, or
 * a shell that could not start the activity. Callers must treat it as a real
 * failure and say so; that is the whole point of the return value.
 */
export async function openExternal(url: string, style: OpenStyle = "over"): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!ALLOWED.has(parsed.protocol)) return false;

  if (hasNativeChannel()) {
    // Null when the shell never answered — which is a failure, not a success
    // we failed to hear about.
    // Two verbs, one answer: the shell replies `open:ok`/`open:fail` either
    // way, so only the request says which window it wants.
    const verb = style === "browser" ? "openbrowser:" : "open:";
    return (await nativeRequest(`${verb}${parsed.href}`, "open:", REPLY_MS)) === "ok";
  }

  // The browser. NOTE the missing `noopener` in the features string: with it,
  // `window.open` returns null BY SPECIFICATION even when the tab opened, so
  // there is no way to tell success from a blocked popup — and reading that
  // null as failure is what made the web build report "unsubscribe failed" over
  // a page that had just opened. The window handle is what makes the answer
  // honest, so we take it and sever the link immediately instead.
  const win = window.open(parsed.href, "_blank");
  if (!win) return false;
  try {
    win.opener = null;
  } catch {
    /* cross-origin refusal — the page is open either way */
  }
  return true;
}
