"use client";

import { useEffect, useMemo, useState } from "react";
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
  onClose,
}: {
  messageId: string;
  onClose: () => void;
}) {
  const { prefs } = usePrefs();
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [showImages, setShowImages] = useState(prefs.loadRemoteImages);
  useOnEscape(onClose);
  useBackClose(onClose);

  useEffect(() => {
    let alive = true;
    api
      .messageSource(messageId)
      .then((r) => {
        if (alive) setHtml(r.html);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [messageId]);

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
          <span className="truncate text-[14px] font-semibold">מקור ההודעה</span>
          <div className="flex items-center gap-1">
            {hasBlocked && (
              <button
                onClick={() => setShowImages((v) => !v)}
                className="flex items-center gap-1 rounded px-2 py-1 text-[12px] font-medium"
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
            <div className="flex h-full items-center justify-center px-6 text-center text-[14px] text-neutral-500">
              לא ניתן לטעון את מקור ההודעה.
            </div>
          ) : doc == null ? (
            <div className="flex h-full items-center justify-center text-neutral-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : (
            <iframe
              title="מקור ההודעה"
              srcDoc={doc}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              className="h-full w-full border-0 bg-white"
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
