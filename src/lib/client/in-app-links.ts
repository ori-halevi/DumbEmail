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
// EXTERNAL links are swallowed here too — but ONLY in the native shell. There,
// a mail body renders in a sandboxed iframe, Android's WebView turns
// `target="_blank"` into a TOP-frame navigation (it has no second window to
// open), and the sandbox refuses that, silently. The link simply dies, so the
// page has to take over. See external-links.ts.
//
// IN A BROWSER WE DO NOT TOUCH THEM. Nothing was ever broken there, and taking
// them over made it worse: `window.open` with `noopener` returns null even on
// success, so the click was not swallowed, the anchor's own target=_blank fired
// as well, and every external link in a mail opened TWICE.
//
// This listener is the right place because it is already installed in BOTH
// documents: ours and the iframe's. Note WHY the iframe's own content cannot
// abuse that: NOT because the native channel is origin-bound — the iframe is
// `allow-same-origin` on a srcdoc, so it INHERITS our origin, which is exactly
// why we can reach into its document at all. What actually stops mail content
// is that the iframe has no `allow-scripts`, and that Java drops any message
// that did not come from the main frame. Do not add `allow-scripts` to that
// iframe on the strength of the origin binding; it would put a stranger's
// JavaScript in our own origin, with our session cookie and our OPFS database.

import { canOpenExternal, needsShellToOpen, openExternal } from "./external-links";
import { pushToast } from "./toast";
import { makeT } from "@/lib/i18n";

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
    // In a browser the anchor already works. Leave it entirely alone.
    if (!needsShellToOpen()) return;
    // A scheme we will not hand to the system keeps whatever behaviour it had,
    // rather than being turned into a second kind of dead link.
    if (!canOpenExternal(url.href)) return;
    // The browser cannot open this one, so the click is ours now — swallowed
    // before the answer arrives, because the alternative is the dead
    // TOP-frame navigation. If nothing opens, SAY SO: a tap that does nothing
    // and explains nothing is the bug this whole path exists to remove.
    e.preventDefault();
    void openExternal(url.href).then((opened) => {
      if (opened) return;
      const t = makeT(document.documentElement.lang === "en" ? "en" : "he");
      pushToast({ kind: "warning", message: t("link.openFailed") });
    });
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
