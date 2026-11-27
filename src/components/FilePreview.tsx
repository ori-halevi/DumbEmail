"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ExternalLink, Download, Loader2, FileQuestion } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useBackClose } from "@/components/util/useBackClose";
import { useOnEscape } from "@/components/util/useOnEscape";
import { openFile, saveFile } from "@/lib/client/save-file";
import { isNativeShell } from "@/lib/client/shell";
import { pushToast, toastSuccess } from "@/lib/client/toast";

// Looking at a file without leaving the chat.
//
// Handing a PDF to Drive works, but it costs the person a chooser, a second app
// and a trip back — for a glance at an invoice. So the two kinds of file that
// can be drawn are drawn here, and only what genuinely cannot be is handed over:
//
//   PDF   → pdf.js, which is the only PDF engine available to us (a WebView,
//           unlike Chrome, ships no viewer of its own).
//   text  → as itself.
//   rest  → an honest card with the handover behind a button. A .docx is not
//           something we can render, and pretending otherwise would be worse
//           than saying so.
//
// Images and audio never arrive here: they have their own players in the chat.

const TEXT_LIMIT = 400_000;
// 2 is already retina-sharp, and every step above it squares the memory a page
// costs.
const MAX_DPR = 2;
// A hard ceiling per page, whatever the zoom asks for. A page drawn at five
// times the screen width is ~10k × 14k pixels — more than half a gigabyte for
// one sheet of paper, which is how a viewer kills the app it lives in.
const MAX_CANVAS_PX = 4096;
const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
// How far outside the screen a page is still worth drawing. Narrow enough that
// a long document never holds more than a few canvases at once.
const NEAR = "150% 0px";

function isTextual(mime: string, filename: string): boolean {
  const m = mime.toLowerCase();
  if (m.startsWith("text/")) return true;
  if (m === "application/json" || m === "application/xml" || m === "application/csv") return true;
  return /\.(txt|log|csv|json|xml|md|ics|vcf|srt)$/i.test(filename);
}

function isPdf(mime: string, filename: string): boolean {
  return mime.toLowerCase().includes("pdf") || /\.pdf$/i.test(filename);
}

export function FilePreview({
  load,
  filename,
  mime,
  origin,
  onClose,
}: {
  /**
   * Fetches the bytes. A FUNCTION, not a Blob, because the viewer opens on the
   * tap and loads inside itself — waiting for an attachment to come down from
   * IMAP first would put a beat between the finger and the window, and the
   * window would no longer look like it came out of the button.
   */
  load: () => Promise<Blob | null>;
  filename: string;
  mime: string;
  /** Screen point the viewer grows out of — the button that opened it. */
  origin?: { x: number; y: number } | null;
  onClose: () => void;
}) {
  const t = useT();
  const [state, setState] = useState<"loading" | "pdf" | "text" | "unsupported" | "failed">(
    "loading",
  );
  const [text, setText] = useState("");
  // Held for the save and hand-over buttons, which need the bytes themselves.
  const [blob, setBlob] = useState<Blob | null>(null);
  // One entry per page, at scale 1 — enough to reserve the right shape before
  // anything is drawn, so the scrollbar is honest from the first frame.
  const [shapes, setShapes] = useState<{ w: number; h: number }[]>([]);
  const [zoom, setZoom] = useState(1);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const slots = useRef<(HTMLDivElement | null)[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const docRef = useRef<any>(null);
  // The zoom each page was last drawn at, so a redraw can skip what is current
  // and an in-flight render can notice it has been overtaken.
  const drawnAt = useRef<number[]>([]);
  const zoomRef = useRef(1);
  // The live pinch: the finger spread it began at, and the zoom at that moment.
  // A ref, because a gesture must not re-render per frame.
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);

  // Every way out of this viewer goes through requestClose, so the exit plays
  // instead of the file blinking out of existence.
  //
  // .m-expand rather than .m-screen: this is not a screen pushed onto a stack,
  // it is a file opening out of the eye that was tapped — so it grows from that
  // point and shrinks back into it. (.m-pop was the first attempt and was
  // nearly invisible: a popover's 6% scale is nothing at full-screen size.)
  const { closing, requestClose } = useAnimatedClose(onClose);
  useBackClose(requestClose);
  useOnEscape(requestClose);

  // ── open ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const blob = await load();
        if (cancelled) return;
        if (!blob) {
          setState("failed");
          return;
        }
        setBlob(blob);
        if (isPdf(mime, filename)) {
          // Loaded on demand: the engine is most of a megabyte, and most chats
          // never open one.
          const pdfjs = await import("pdfjs-dist");
          // The worker is served from public/ (like sqlite3.wasm) rather than
          // bundled — pdf.js spawns it itself, by URL. Without one it would
          // parse on the main thread and freeze the app on a large file.
          pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
          const data = new Uint8Array(await blob.arrayBuffer());
          // Those two directories are copies in public/ for the same reason.
          // Without them a Hebrew invoice renders with letters missing: the
          // document names a font it does not embed, pdf.js goes to fetch the
          // standard one, finds nothing, and drops the glyphs it cannot map.
          const doc = await pdfjs.getDocument({
            data,
            standardFontDataUrl: "/pdfjs/standard_fonts/",
            cMapUrl: "/pdfjs/cmaps/",
            cMapPacked: true,
          }).promise;
          if (cancelled) return;
          docRef.current = doc;
          const sizes: { w: number; h: number }[] = [];
          for (let n = 1; n <= doc.numPages; n++) {
            const v = (await doc.getPage(n)).getViewport({ scale: 1 });
            sizes.push({ w: v.width, h: v.height });
          }
          if (cancelled) return;
          drawnAt.current = sizes.map(() => 0);
          setShapes(sizes);
          setState("pdf");
          return;
        }
        if (isTextual(mime, filename)) {
          const raw = await blob.slice(0, TEXT_LIMIT).text();
          if (cancelled) return;
          setText(raw);
          setState("text");
          return;
        }
        setState("unsupported");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      docRef.current?.destroy?.();
      docRef.current = null;
    };
    // `load` is a fresh closure on every render of the chip; re-running this on
    // it would re-fetch the file forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filename, mime]);

  // ── drawing ─────────────────────────────────────────────────────────────
  // One page at a time, into the slot already holding its place. A canvas holds
  // pixels, not text, so a page magnified past the resolution it was drawn at
  // is a blurry picture of an invoice — the one thing someone zooms in to read.
  const drawPage = useCallback(async (index: number) => {
    const doc = docRef.current;
    const slot = slots.current[index];
    const factor = zoomRef.current;
    if (!doc || !slot) return;
    if (drawnAt.current[index] === factor) return;
    drawnAt.current[index] = factor;
    try {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      const css = slot.clientWidth || 320;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const pixels = Math.min(css * dpr, MAX_CANVAS_PX);
      const viewport = page.getViewport({ scale: pixels / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.display = "block";
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      // A pinch landed on a different zoom while this was rendering; the result
      // is already stale, and a newer pass is on its way.
      if (drawnAt.current[index] !== factor) return;
      slot.replaceChildren(canvas);
    } catch {
      drawnAt.current[index] = 0; // let it be retried
    }
  }, []);

  // Only what is on screen (or nearly) is ever drawn, and a page that scrolls
  // far away gives its pixels back. A sixty-page PDF would otherwise be a
  // gigabyte of canvases.
  useEffect(() => {
    if (state !== "pdf") return;
    const root = scrollRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const i = Number((entry.target as HTMLElement).dataset.page);
          if (Number.isNaN(i)) continue;
          if (entry.isIntersecting) {
            void drawPage(i);
          } else {
            drawnAt.current[i] = 0;
            (entry.target as HTMLElement).replaceChildren();
          }
        }
      },
      { root, rootMargin: NEAR },
    );
    for (const slot of slots.current) if (slot) io.observe(slot);
    return () => io.disconnect();
  }, [state, shapes.length, drawPage]);

  // Redraw once the fingers stop, not during the gesture: re-rendering a PDF
  // per frame would stutter, and the stretched bitmap is a fine stand-in for
  // the second a pinch lasts.
  useEffect(() => {
    zoomRef.current = zoom;
    if (state !== "pdf") return;
    const id = window.setTimeout(() => {
      const root = scrollRef.current;
      if (!root) return;
      const box = root.getBoundingClientRect();
      slots.current.forEach((slot, i) => {
        if (!slot) return;
        const r = slot.getBoundingClientRect();
        const near = r.bottom > box.top - box.height && r.top < box.bottom + box.height;
        if (near) void drawPage(i);
      });
    }, 250);
    return () => window.clearTimeout(id);
  }, [zoom, state, drawPage]);

  // ── gestures ────────────────────────────────────────────────────────────
  // Pinch to zoom. A WebView will not do this for us: the app's viewport is
  // fixed (otherwise the whole UI would zoom, header and all), so the page
  // itself has to read the gesture. Zooming by WIDTH rather than by transform
  // leaves the browser's own scrolling in charge of panning, in both axes.
  const spread = (touches: React.TouchList) =>
    Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 2) return;
    pinch.current = { distance: spread(e.touches), zoom };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const p = pinch.current;
    if (!p || e.touches.length !== 2 || p.distance <= 0) return;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (p.zoom * spread(e.touches)) / p.distance));
    const host = scrollRef.current;
    if (host && next !== zoom) {
      // Keep whatever is between the fingers where it is, instead of letting
      // the document slide out from under them.
      const rect = host.getBoundingClientRect();
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const ratio = next / zoom;
      host.scrollLeft = (host.scrollLeft + midX) * ratio - midX;
      host.scrollTop = (host.scrollTop + midY) * ratio - midY;
    }
    setZoom(next);
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) pinch.current = null;
  };

  // ── actions ─────────────────────────────────────────────────────────────
  const handOver = async () => {
    if (!blob) return;
    const ok = await openFile(blob, filename, mime);
    if (!ok) pushToast({ kind: "warning", message: t("file.previewFailed") });
  };

  const keep = async () => {
    if (!blob) return;
    const ok = await saveFile(blob, filename);
    if (!isNativeShell()) return;
    if (ok) toastSuccess(t("file.saved"));
    else pushToast({ kind: "warning", message: t("file.saveFailed") });
  };

  return createPortal(
    <div
      className="m-expand fixed inset-0 z-[120] flex flex-col"
      data-closing={closing || undefined}
      style={{
        background: "var(--chat-bg)",
        transformOrigin: origin ? `${origin.x}px ${origin.y}px` : "center",
      }}
    >
      <div
        className="flex shrink-0 items-center gap-1 px-2"
        style={{
          background: "var(--chat-panel)",
          borderBottom: "1px solid var(--border)",
          paddingTop: "max(env(safe-area-inset-top), 0.5rem)",
          paddingBottom: "0.5rem",
        }}
      >
        <button
          type="button"
          onClick={requestClose}
          aria-label={t("common.close")}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:bg-black/10"
        >
          <X className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1 truncate text-[0.875rem] font-medium" dir="auto">
          {filename}
        </div>
        <button
          type="button"
          onClick={() => void keep()}
          disabled={!blob}
          style={{ opacity: blob ? 1 : 0.4 }}
          aria-label={t("preview.save")}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:bg-black/10"
        >
          <Download className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => void handOver()}
          disabled={!blob}
          style={{ opacity: blob ? 1 : 0.4 }}
          aria-label={t("preview.openExternal")}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:bg-black/10"
        >
          <ExternalLink className="h-5 w-5" />
        </button>
      </div>

      <div
        ref={scrollRef}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2.5))}
        className={`min-h-0 flex-1 overflow-y-auto px-2 pb-4 ${
          zoom > 1 ? "overflow-x-auto" : "overflow-x-hidden"
        }`}
        // The browser must not also interpret the pinch, or the two fight.
        style={{ touchAction: zoom > 1 ? "pan-x pan-y" : "pan-y" }}
      >
        {state === "loading" && (
          <div className="flex h-full items-center justify-center" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-7 w-7 animate-spin" />
          </div>
        )}

        {state === "pdf" && (
          <div style={{ width: `${zoom * 100}%` }}>
            {shapes.map((s, i) => (
              <div
                key={i}
                data-page={i}
                ref={(el) => {
                  slots.current[i] = el;
                }}
                className="mb-2 overflow-hidden rounded bg-white"
                // Reserved before anything is drawn, so the page does not jump
                // under the finger as canvases arrive.
                style={{ aspectRatio: `${s.w} / ${s.h}` }}
              />
            ))}
            <div className="py-2 text-center text-[0.75rem]" style={{ color: "var(--muted)" }}>
              {shapes.length === 1
                ? t("preview.onePage")
                : t("preview.pages", { n: String(shapes.length) })}
            </div>
          </div>
        )}

        {state === "text" && (
          <pre
            dir="auto"
            className="whitespace-pre-wrap break-words rounded-lg bg-white p-3 text-[0.8125rem] leading-relaxed"
            style={{ color: "#111" }}
          >
            {text}
          </pre>
        )}

        {(state === "unsupported" || state === "failed") && (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            <FileQuestion className="h-10 w-10" style={{ color: "var(--muted)" }} />
            <p className="text-[0.9375rem]" style={{ color: "var(--muted)" }}>
              {t(state === "failed" ? "preview.failed" : "preview.cantShow")}
            </p>
            <button
              type="button"
              onClick={() => void handOver()}
              className="rounded-full px-5 py-2.5 text-[0.9375rem] font-semibold text-white"
              style={{ background: "var(--accent)" }}
            >
              {t("preview.openExternal")}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
