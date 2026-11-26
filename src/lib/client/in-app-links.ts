// A link to DumbEmail ITSELF (someone mails you a link to a chat, or you saved one
// in Saved Messages) must navigate inside the app — not open a new window.
//
// Every link in a mail body carries target="_blank" (sanitizeEmailHtml,
// LinkedText), which is right for the outside web. But for our own origin, in the
// installed Android app, Chrome opens it in a Custom Tab over the app: a SECOND
// DumbEmail instance. Two instances fight over the one OPFS database (the second
// shows "DumbEmail is open in another tab"), and Chrome's translate bar pops up
// in that tab. Seen on the real phone, 2026-09-24.
//
// So a same-origin link tap is swallowed and routed through the app's router,
// exactly like tapping a chat row.
//
// EXTERNAL links are swallowed here too, and handed to `openExternal`. Letting
// the browser have them does not work in the native shell: a mail body renders
// in a sandboxed iframe, Android's WebView turns `target="_blank"` into a
// TOP-frame navigation (it has no second window to open), and the sandbox
// refuses that — silently. The link simply dies. See external-links.ts for the
// full chain and the Custom Tab that replaces it.
//
// This listener is the right place because it is already installed in BOTH
// documents: ours and the iframe's. The iframe cannot reach the native channel
// itself (it is origin-bound, deliberately), but this handler is OUR code
// running in OUR realm — it only borrows the iframe's click.

import { openExternal } from "./external-links";

type Navigate = (path: string) => void;

let navigate: Navigate | null = null;

/** Set by the app shell once the router exists. */
export function setInAppNavigator(fn: Navigate | null): void {
  navigate = fn;
}

function onClick(e: MouseEvent) {
  // The app's own handlers (selection mode, the click a swipe leaves behind) veto
  // first — this listens in the bubble phase on the document.
  if (e.defaultPrevented || e.button !== 0) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  // `navigate` is NOT required here: it gates the in-app half only. An external
  // link must still open before the router has registered itself.
  if (!a || a.hasAttribute("download")) return;
  let url: URL;
  try {
    // Resolve against OUR origin: inside the srcdoc iframe the base is about:srcdoc.
    url = new URL(a.getAttribute("href") ?? "", window.location.origin);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) {
    // Out of the app. Only swallow the click if something actually took the
    // link: a scheme openExternal refuses keeps whatever behaviour it had,
    // rather than being turned into a second kind of dead link.
    if (openExternal(url.href)) e.preventDefault();
    return;
  }
  // API/asset URLs (an attachment download, say) aren't screens — leave them be.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/")) return;
  if (!navigate) return;
  e.preventDefault();
  navigate(url.pathname + url.search + url.hash);
}

/** Route same-origin link taps in `doc` through the app. Returns the uninstaller.
 *  Pass an iframe's document too — its clicks never reach ours. */
export function installInAppLinks(doc: Document = document): () => void {
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}
