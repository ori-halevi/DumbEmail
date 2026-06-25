"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image as ImageIcon, X, Loader2 } from "lucide-react";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";

// Wrap the fidelity-sanitized body in a self-contained white-page document for a
// sandboxed iframe. Remote images stay hidden until the reader opts in; when they
// do, we swap the held-back URLs into real src. No scripts run (the iframe has no
// allow-scripts), and `referrer: no-referrer` keeps image loads from leaking.
function buildDoc(body: string, showImages: boolean): string {
  const shown = showImages ? body.replace(/data-blocked-src=/g, "src=") : body;
  const hideBlocked = showImages ? "" : "img[data-blocked-src]{display:none}";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<style>
  html{background:#fff;color:#1a1a1a;-webkit-text-size-adjust:100%;}
  body{margin:0;padding:14px;font:14px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;word-break:break-word;overflow-wrap:anywhere;}
  img{max-width:100%;height:auto;}
  a{color:#1a56db;}
  table{max-width:100%;}
  ${hideBlocked}
</style></head><body dir="auto">${shown}</body></html>`;
}

// The "show original" lightbox: the email exactly as designed, rendered on a
// white page inside a sandboxed iframe so its own layout/colours work without
// clashing with the app theme — and without any of its markup touching the app.
export function EmailSourceView({
  messageId,
  load,
  onClose,
}: {
  // Either a cached message id (fetched via /api/messages/[id]/source) OR a custom
  // loader that resolves the fidelity HTML (e.g. a live Spam/Trash message).
  messageId?: string;
  load?: () => Promise<string>;
  onClose: () => void;
}) {
  const { prefs } = usePrefs();
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [showImages, setShowImages] = useState(prefs.loadRemoteImages);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  useOnEscape(onClose);
  useBackClose(onClose);

  // Some emails are built on fixed-width layouts (wide tables, pixel-sized
  // images) that render wider than a phone screen. Inside a sandboxed iframe the
  // reader can't pinch-zoom out, so we measure the content and scale the body
  // down to fit the viewport. No script runs in the email (sandbox has no
  // allow-scripts); we only read the layout from the parent via allow-same-origin.
  const fitToWidth = useCallback(() => {
    const ifr = iframeRef.current;
    let body: HTMLElement | undefined;
    try {
      body = ifr?.contentDocument?.body ?? undefined;
    } catch {
      return; // cross-origin guard — leave content untouched
    }
    if (!ifr || !body) return;
    // Reset any prior scaling before re-measuring.
    body.style.transform = "";
    body.style.width = "";
    const available = ifr.clientWidth;
    const natural = body.scrollWidth;
    if (available > 0 && natural > available) {
      const scale = available / natural;
      body.style.transformOrigin = "top left";
      body.style.transform = `scale(${scale})`;
      body.style.width = `${100 / scale}%`;
    }
  }, []);

  useEffect(() => {
    window.addEventListener("resize", fitToWidth);
    return () => window.removeEventListener("resize", fitToWidth);
  }, [fitToWidth]);

  useEffect(() => {
    let alive = true;
    const fetcher = load
      ? load()
      : messageId
        ? api.messageSource(messageId).then((r) => r.html)
        : Promise.reject(new Error("no source"));
    fetcher
      .then((h) => {
        if (alive) setHtml(h);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [messageId, load]);

  const hasBlocked = useMemo(() => (html ?? "").includes("data-blocked-src"), [html]);
  const doc = useMemo(
    () => (html != null ? buildDoc(html, showImages) : null),
    [html, showImages],
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex flex-col"
      style={{ background: "rgba(0,0,0,0.55)" }}
      onClick={onClose}
    >
      <div
        className="mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between gap-2 px-3 py-2"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <span className="truncate text-[0.875rem] font-semibold">מקור ההודעה</span>
          <div className="flex items-center gap-1">
            {hasBlocked && (
              <button
                onClick={() => setShowImages((v) => !v)}
                className="flex items-center gap-1 rounded px-2 py-1 text-[0.75rem] font-medium"
                style={{ background: "rgba(0,0,0,0.06)", color: "var(--muted)" }}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                {showImages ? "הסתר תמונות" : "הצג תמונות"}
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="סגור"
              className="rounded p-1.5"
              style={{ color: "var(--muted)" }}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="relative flex-1 bg-white">
          {error ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-[0.875rem] text-neutral-500">
              לא ניתן לטעון את מקור ההודעה.
            </div>
          ) : doc == null ? (
            <div className="flex h-full items-center justify-center text-neutral-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              title="מקור ההודעה"
              srcDoc={doc}
              sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
              referrerPolicy="no-referrer"
              onLoad={fitToWidth}
              className="h-full w-full border-0 bg-white"
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
