// Open links that leave the app in the DEVICE's browser, not inside the app.
//
// Every link we render already carries target="_blank" (sanitizeEmailHtml,
// LinkedText, the link-preview card). In a browser tab and on desktop that is a
// real new browser tab — nothing to do. But in the INSTALLED app on Android,
// Chrome keeps an out-of-scope target=_blank link inside the app: it opens in an
// in-app Custom Tab over our window, which reads as "the link opened inside
// DumbEmail". The web has no attribute for "use the system browser".
//
// What does work is handing Android the link as an intent: VIEW + BROWSABLE +
// FLAG_ACTIVITY_NEW_TASK makes the OS resolve it the way any app's link would —
// the user's default browser, or the app that owns the link (a YouTube link opens
// YouTube, a maps link opens Maps). NEW_TASK is the part that matters: VIEW alone
// can still be kept in the standalone window. It must be dispatched as a genuine
// anchor navigation inside the tap — Android only routes intent:// through its
// resolver for link navigations, not for scripted location changes.
//
// iOS home-screen apps have no equivalent (Safari always shows its own sheet), so
// there, and everywhere else, the plain target=_blank behavior stands.

import { getPlatform, isStandalone } from "@/lib/client/pwa";

// FLAG_ACTIVITY_NEW_TASK
const NEW_TASK = "0x10000000";

/** The Android intent that opens an http(s) URL outside the app, or null when the
 *  URL isn't one we hand off. The browser_fallback_url is what Chrome loads if no
 *  activity can take the intent at all, so the tap never dead-ends. */
export function toAndroidIntentUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const scheme = url.protocol.slice(0, -1);
  // The "#Intent;…" block occupies the fragment, so a link's own #fragment can't
  // ride along — it's dropped from the intent but kept in the fallback URL.
  const target = `${url.host}${url.pathname}${url.search}`;
  return (
    `intent://${target}#Intent;scheme=${scheme};action=android.intent.action.VIEW;` +
    `category=android.intent.category.BROWSABLE;launchFlags=${NEW_TASK};` +
    `S.browser_fallback_url=${encodeURIComponent(url.href)};end`
  );
}

/** Whether a tap on an external link needs the intent hand-off right now. */
function needsHandoff(): boolean {
  return getPlatform() === "android" && isStandalone();
}

/** Open `href` in the device's browser. Must run inside the user's tap. */
function handOff(href: string): boolean {
  const intent = toAndroidIntentUrl(href);
  if (!intent) return false;
  const a = document.createElement("a");
  a.href = intent;
  a.rel = "noopener noreferrer";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/** Open an external URL from code (not a rendered <a>) — in the device's browser in
 *  the installed Android app, else a new tab. Call it within the user's tap (an
 *  await in between is fine while the tap's activation is still fresh). */
export function openExternal(href: string): void {
  if (needsHandoff() && handOff(href)) return;
  window.open(href, "_blank", "noopener");
}

function onClick(e: MouseEvent) {
  // Anything the app already claimed wins: a selection-mode tap, the click a swipe
  // leaves behind, a link with its own handler.
  if (e.defaultPrevented || e.button !== 0) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const target = e.target as Element | null;
  const a = target?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || a.hasAttribute("download")) return;
  let url: URL;
  try {
    url = new URL(a.href);
  } catch {
    return;
  }
  // Our own pages stay in the app; only links that LEAVE it are handed off.
  if (url.origin === window.location.origin) return;
  if (!needsHandoff()) return;
  if (handOff(url.href)) e.preventDefault();
}

/**
 * Route external link taps in `doc` to the device's browser. Listens in the BUBBLE
 * phase, so the app's own click handlers (React's, which sit below the document)
 * run first and can veto by preventDefault. Returns the uninstaller.
 *
 * Pass an iframe's document too (the "expand" original view): its clicks never
 * reach the parent document on their own.
 */
export function installExternalLinks(doc: Document = document): () => void {
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}
