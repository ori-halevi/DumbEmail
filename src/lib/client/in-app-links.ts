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
// External links keep target=_blank: from an app installed through Chrome, while
// Chrome is the default browser, Android hands every "open in browser" intent
// straight back to Chrome, which loads it IN the app window, replacing DumbEmail
// (tested on the phone: plain VIEW, explicit Chrome component, NEW_TASK |
// MULTIPLE_TASK, googlechrome://). The Custom Tab is the only safe outcome; its ⋮
// menu offers "Open in Chrome".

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
  if (!a || a.hasAttribute("download") || !navigate) return;
  let url: URL;
  try {
    // Resolve against OUR origin: inside the srcdoc iframe the base is about:srcdoc.
    url = new URL(a.getAttribute("href") ?? "", window.location.origin);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  // API/asset URLs (an attachment download, say) aren't screens — leave them be.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/")) return;
  e.preventDefault();
  navigate(url.pathname + url.search + url.hash);
}

/** Route same-origin link taps in `doc` through the app. Returns the uninstaller.
 *  Pass an iframe's document too — its clicks never reach ours. */
export function installInAppLinks(doc: Document = document): () => void {
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}
