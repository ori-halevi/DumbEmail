// Opening a link that leaves the app.
//
// WHY THIS EXISTS. Until now the app had no deliberate way to do it — it left
// the link to the browser and hoped. In the native shell that hope fails, and
// it fails SILENTLY:
//
//   - A mail body renders in a SANDBOXED iframe ("show original"). Android's
//     WebView does not support multiple windows, so it turns `target="_blank"`
//     into a navigation of the TOP frame — which the sandbox forbids, because
//     `allow-top-navigation` is deliberately not set. Chromium logs
//     "Unsafe attempt to initiate navigation... from frame with URL
//     'about:srcdoc'" and drops it. Nothing happens, no error reaches us, and
//     to the user the link is simply dead. (Seen on the phone, 2026-11-26: the
//     Unsubscribe link in a Hostinger mail.)
//   - `window.open` returns null in that same WebView, for the same reason. So
//     "leave channel" falling back to the sender's own page was silent too.
//
// So the page stops relying on the browser and ASKS THE SHELL, which opens a
// Custom Tab — a browser that floats OVER the app with a ✕ that comes back.
// Without it, Android hands the intent to Chrome, which loads the page INSIDE
// our own task and replaces DumbEmail (observed: `START u0 {act=VIEW ...} from
// uid 10467 (com.dumbemail.app)` with LAUNCH_MULTIPLE in task 3049).
//
// ON THE WEB nothing changes: `window.open` works there.
"use client";

import { nativeSend, hasNativeChannel } from "./native-channel";

/**
 * Schemes we are willing to hand to the system.
 *
 * An allow-list, NOT a block-list, and checked again in Java. The href can come
 * from an email, which is a stranger's HTML: `intent://` can start an arbitrary
 * component, `file://` reads the device, and a WebView's `javascript:` handling
 * is not something to bet a mailbox on. Only the two schemes that mean "a page
 * on the web", plus mailto — which is dead in the sandbox for exactly the same
 * reason and is ordinary in a mail footer.
 */
const ALLOWED = new Set(["http:", "https:", "mailto:"]);

/**
 * Open `url` outside the app.
 *
 * Returns false when the link was refused — the caller then leaves the event
 * alone rather than swallowing it, so a scheme we do not handle keeps whatever
 * behaviour it had instead of becoming a second dead link.
 */
export function openExternal(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!ALLOWED.has(parsed.protocol)) return false;

  // The shell first: inside the app this is the ONLY path that works from a
  // sandboxed frame, because the sandbox restricts the page, not the channel.
  if (hasNativeChannel() && nativeSend(`open:${parsed.href}`)) return true;

  // Browser. `noopener` because the opened page must not get a handle on us.
  const win = window.open(parsed.href, "_blank", "noopener");
  return win !== null;
}
