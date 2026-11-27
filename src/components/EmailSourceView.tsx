"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Image as ImageIcon,
  X,
  Loader2,
  ZoomIn,
  ZoomOut,
  RotateCwSquare,
  RotateCcwSquare,
} from "lucide-react";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useBackClose } from "@/components/util/useBackClose";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { linkifyHtml } from "@/lib/mail/linkify";
import { installInAppLinks } from "@/lib/client/in-app-links";

// Wrap the fidelity-sanitized body in a self-contained white-page document for a
// sandboxed iframe. Remote images stay hidden until the reader opts in; when they
// do, we swap the held-back URLs into real src. No scripts run (the iframe has no
// allow-scripts), and `referrer: no-referrer` keeps image loads from leaking.
function buildDoc(body: string, showImages: boolean): string {
  // Bare URLs typed as text become links here too, like in the bubble.
  const linked = linkifyHtml(body);
  const shown = showImages ? linked.replace(/data-blocked-src=/g, "src=") : linked;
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

const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const ZOOM_STEP = 1.25;

// The "show original" lightbox: the email exactly as designed, rendered on a
// white page inside a sandboxed iframe so its own layout/colours work without
// clashing with the app theme — and without any of its markup touching the app.
export function EmailSourceView({
  messageId,
  load,
  origin,
  onClose,
}: {
  // Either a cached message id (fetched via /api/messages/[id]/source) OR a custom
  // loader that resolves the fidelity HTML (e.g. a live Spam/Trash message).
  messageId?: string;
  load?: () => Promise<string>;
  /** Where the mail was tapped — the view opens out of that point. */
  origin?: { x: number; y: number } | null;
  onClose: () => void;
}) {
  const { prefs, t } = usePrefs();
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState(false);
  // View-source is an explicit "show me the real thing" action, so images are
  // ON by default here (independent of the privacy-minded global chat default).
  // The reader can still hide them with the toggle.
  const [showImages, setShowImages] = useState(true);
  // null = auto fit-to-width; a number = the reader's chosen zoom (absolute body scale).
  const [scale, setScale] = useState<number | null>(null);
  // Landscape mode: `rotated` is the logical on/off; `cssRotate` means we're using
  // the CSS faux-rotation fallback (iOS/unsupported) rather than a real orientation lock.
  const [rotated, setRotated] = useState(false);
  const [cssRotate, setCssRotate] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef(1); // last computed fit-to-width scale (base for zoom buttons)
  // Opening a mail is not a navigation, so it grows out of the point it was
  // tapped and shrinks back into it; every exit — Esc, Back, ✕, the backdrop —
  // goes through requestClose so none of them can skip the way out.
  const { closing, requestClose } = useAnimatedClose(onClose);
  useOnEscape(requestClose);
  useBackClose(requestClose);

  const getBody = (): HTMLElement | null => {
    try {
      return iframeRef.current?.contentDocument?.body ?? null;
    } catch {
      return null; // cross-origin guard — leave content untouched
    }
  };

  // Some emails are built on fixed-width layouts (wide tables, pixel-sized images)
  // that render wider than a phone screen. We measure the content and, unless the
  // reader has picked a zoom, scale the body to fit the viewport width. We use CSS
  // `zoom` (not `transform`) so zooming changes real layout size: when the reader
  // zooms IN past fit, the body genuinely overflows the iframe and its own document
  // gains scrollbars — so nothing is clipped and touch-panning works natively.
  // No script runs in the email (sandbox has no allow-scripts); we only read layout
  // via allow-same-origin.
  const refit = useCallback(() => {
    const ifr = iframeRef.current;
    const body = getBody();
    if (!ifr || !body) return;
    // Reset before measuring so the natural width isn't read through a prior zoom.
    body.style.removeProperty("zoom");
    const available = ifr.clientWidth;
    const natural = body.scrollWidth || available;
    const fit = available > 0 && natural > available ? available / natural : 1;
    fitRef.current = fit;
    const s = scale ?? fit;
    if (s !== 1) body.style.setProperty("zoom", String(s));
  }, [scale]);

  // Re-apply on any change that moves the goalposts: new doc, images toggled,
  // zoom changed, or the panel rotated (iframe width changes with orientation).
  useEffect(() => {
    const id = requestAnimationFrame(refit);
    return () => cancelAnimationFrame(id);
  }, [refit, rotated]);

  useEffect(() => {
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, [refit]);

  const onIframeLoad = useCallback(() => {
    refit();
    // A link to DumbEmail itself must navigate the app, not open a second instance;
    // the iframe's clicks never reach the app's document-level handler, so hook its
    // own document (fresh per load — the listener goes with it).
    const frameDoc = iframeRef.current?.contentDocument;
    if (frameDoc) installInAppLinks(frameDoc);
    // Images finish loading after the document does, changing the content width —
    // re-fit as each lands so the default view still shows the whole email.
    const body = getBody();
    body?.querySelectorAll("img").forEach((img) => {
      if (!(img as HTMLImageElement).complete) {
        img.addEventListener("load", refit, { once: true });
        img.addEventListener("error", refit, { once: true });
      }
    });
  }, [refit]);

  const zoomBy = (factor: number) => {
    const base = scale ?? fitRef.current;
    setScale(Math.min(MAX_SCALE, Math.max(MIN_SCALE, base * factor)));
  };

  // Landscape: prefer a real orientation lock (Android Chrome needs fullscreen
  // first); fall back to a CSS 90° rotation where that isn't supported (iOS Safari,
  // or a PWA pinned to portrait). Toggling off reverses whichever path we took.
  const toggleRotate = useCallback(async () => {
    if (rotated) {
      try {
        await (screen.orientation as ScreenOrientation & { unlock?: () => void })?.unlock?.();
      } catch {
        /* ignore */
      }
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
      } catch {
        /* ignore */
      }
      setRotated(false);
      setCssRotate(false);
      return;
    }
    const el = rootRef.current;
    try {
      if (el?.requestFullscreen && !document.fullscreenElement) {
        await el.requestFullscreen();
      }
      await (screen.orientation as ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      }).lock?.("landscape");
      setRotated(true);
      setCssRotate(false);
    } catch {
      // iOS / unsupported: fake it with a CSS rotate.
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
      } catch {
        /* ignore */
      }
      setRotated(true);
      setCssRotate(true);
    }
  }, [rotated]);

  // If the user leaves fullscreen by a system gesture, drop our rotated state.
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement && rotated && !cssRotate) setRotated(false);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [rotated, cssRotate]);

  // Always release the orientation lock / fullscreen when the lightbox unmounts.
  useEffect(() => {
    return () => {
      try {
        (screen.orientation as ScreenOrientation & { unlock?: () => void })?.unlock?.();
      } catch {
        /* ignore */
      }
      try {
        if (document.fullscreenElement) void document.exitFullscreen();
      } catch {
        /* ignore */
      }
    };
  }, []);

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

  const iconBtn =
    "flex items-center justify-center rounded p-1.5 disabled:opacity-40";

  return createPortal(
    <div
      ref={rootRef}
      className="m-backdrop fixed inset-0 z-[60] flex flex-col"
      data-closing={closing || undefined}
      style={{ background: "rgba(0,0,0,0.55)" }}
      onClick={requestClose}
    >
      <div
        className={
          (rotated
            ? "flex flex-col overflow-hidden bg-white"
            : "mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden") +
          // Not while rotated: that layout is already driven by a transform of
          // its own, and two would fight.
          (cssRotate || rotated ? "" : " m-expand")
        }
        style={
          cssRotate
            ? {
                position: "fixed",
                top: 0,
                left: 0,
                width: "100vh",
                height: "100vw",
                transformOrigin: "top left",
                transform: "rotate(90deg) translateY(-100%)",
              }
            : rotated
              ? { width: "100%", height: "100%" }
              : origin
                ? { transformOrigin: `${origin.x}px ${origin.y}px` }
                : undefined
        }
        onClick={(e) => e.stopPropagation()}
      >
        {/* No "message source" title: the reader knows what they just opened,
            and on a phone that line was the widest thing in a bar that needed
            the room for its controls. */}
        <div
          className="flex items-center justify-end gap-1 px-2 py-1.5"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <div className="flex items-center gap-1" style={{ color: "var(--muted)" }}>
            <button
              onClick={() => zoomBy(1 / ZOOM_STEP)}
              aria-label={t("source.zoomOut")}
              title={t("source.zoomOut")}
              className={iconBtn}
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              onClick={() => zoomBy(ZOOM_STEP)}
              aria-label={t("source.zoomIn")}
              title={t("source.zoomIn")}
              className={iconBtn}
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            {scale != null && (
              <button
                onClick={() => setScale(null)}
                className="rounded px-1.5 py-1 text-[0.7rem] font-medium tabular-nums"
                style={{ background: "rgba(0,0,0,0.06)" }}
                title={t("source.fitWidth")}
              >
                {Math.round(scale * 100)}%
              </button>
            )}
            {/* A page with an arrow turning around it. A bare rectangle was
                tried first and read as "some rectangle" — the arrow is what
                carries the verb; the direction it turns is the way the view is
                about to go. Lit while landscape is on, like a toggle. */}
            <button
              onClick={toggleRotate}
              aria-label={rotated ? t("source.portrait") : t("source.landscape")}
              title={rotated ? t("source.portrait") : t("source.landscape")}
              className={iconBtn}
              style={rotated ? { color: "var(--accent, #1a56db)" } : undefined}
            >
              {rotated ? (
                <RotateCcwSquare className="h-4 w-4" />
              ) : (
                <RotateCwSquare className="h-4 w-4" />
              )}
            </button>
            {hasBlocked && (
              <button
                onClick={() => setShowImages((v) => !v)}
                className="flex items-center gap-1 rounded px-2 py-1 text-[0.75rem] font-medium"
                style={{ background: "rgba(0,0,0,0.06)" }}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                {showImages ? t("chat.hideImages") : t("chat.showImages")}
              </button>
            )}
            <button onClick={requestClose} aria-label={t("common.close")} className={iconBtn}>
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="relative flex-1 bg-white">
          {error ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-[0.875rem] text-neutral-500">
              {t("source.loadFailed")}
            </div>
          ) : doc == null ? (
            <div className="flex h-full items-center justify-center text-neutral-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              title={t("source.frameTitle")}
              srcDoc={doc}
              sandbox="allow-popups allow-same-origin"
              referrerPolicy="no-referrer"
              onLoad={onIframeLoad}
              className="h-full w-full border-0 bg-white"
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
