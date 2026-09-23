"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { useKeyboardViewport } from "@/components/util/useKeyboardViewport";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";

// How far the sheet must be dragged down before release dismisses it.
const SWIPE_DISMISS_PX = 90;

// The app's standard modal idiom: a dimmed backdrop with a panel that slides up
// from the bottom (WhatsApp/Telegram-style). Dismiss by tapping outside, Esc,
// the device Back button, or dragging the grabber down — each of which slides it
// back down (the .m-backdrop / .m-sheet motion classes).
export function BottomSheet({
  onClose,
  title,
  children,
  // `tall` turns the sheet into a near-full-screen "picker screen" (mobile) /
  // a taller centered modal (desktop) — for content that's a destination list,
  // not a short menu (e.g. the "העבר אל…" forward picker).
  tall = false,
}: {
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  tall?: boolean;
}) {
  const t = useT();
  // Dismissals the sheet itself owns slide it back down first; a close the
  // parent decides (a row picked) unmounts at once.
  const { closing, requestClose } = useAnimatedClose(onClose);
  useOnEscape(requestClose);
  useBackClose(requestClose);
  // Clamp the whole overlay to the visual viewport so an input inside the sheet
  // (rename, etc.) stays above the on-screen keyboard instead of behind it.
  const containerRef = useRef<HTMLDivElement>(null);
  useKeyboardViewport(containerRef);

  const panelRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<number | null>(null);

  // Lock the page behind the sheet so momentum scroll doesn't bleed through the
  // backdrop. Also remember focus and restore it on close (keyboard/SR users).
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevFocus = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, []);

  // Drag-to-dismiss, anchored to the grabber so it never fights the content's
  // own scrolling. Follows the finger down, snaps back if released short.
  function onGrabStart(e: React.TouchEvent) {
    dragStart.current = e.touches[0].clientY;
  }
  function onGrabMove(e: React.TouchEvent) {
    if (dragStart.current == null || !panelRef.current) return;
    const dy = Math.max(0, e.touches[0].clientY - dragStart.current);
    panelRef.current.style.transform = `translateY(${dy}px)`;
  }
  function onGrabEnd(e: React.TouchEvent) {
    if (dragStart.current == null || !panelRef.current) return;
    const dy = Math.max(0, e.changedTouches[0].clientY - dragStart.current);
    dragStart.current = null;
    if (dy > SWIPE_DISMISS_PX) {
      // Leave the panel where the finger let go: the exit animation carries it
      // the rest of the way down from there, instead of snapping up first.
      requestClose();
      return;
    }
    // Released short: glide back up rather than jump.
    const panel = panelRef.current;
    panel.style.transition = "transform var(--dur-fast) var(--ease-out)";
    panel.style.transform = "";
    setTimeout(() => {
      panel.style.transition = "";
    }, 200);
  }

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex flex-col justify-end sm:justify-center"
      onClick={requestClose}
      data-closing={closing || undefined}
    >
      <div className="m-backdrop absolute inset-0 bg-black/40" />
      <div
        ref={panelRef}
        // Mobile: a bottom sheet (rounded top, safe-area inset, drag-to-dismiss).
        // Desktop (sm:): a centered, fully-rounded modal with a ✕ — a mouse can't
        // grab-drag and a sheet sliding from the bottom reads wrong on a big screen.
        className={`m-sheet relative z-10 mx-auto flex max-h-full w-full max-w-2xl flex-col rounded-t-2xl pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-2xl sm:pb-3 ${tall ? "h-[92vh] sm:h-[85vh]" : ""}`}
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Grabber — also the drag-to-dismiss handle. Touch only. */}
        <div
          className="flex justify-center pb-1 pt-2 sm:hidden"
          onTouchStart={onGrabStart}
          onTouchMove={onGrabMove}
          onTouchEnd={onGrabEnd}
        >
          <div className="h-1 w-9 rounded-full" style={{ background: "var(--border)" }} />
        </div>
        {/* Desktop close button (the grabber's mouse-friendly counterpart). */}
        <button
          onClick={requestClose}
          aria-label={t("common.close")}
          className="absolute end-2 top-2 hidden h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-black/5 sm:flex"
          style={{ color: "var(--muted)" }}
        >
          <X className="h-5 w-5" />
        </button>
        {title && <div className="shrink-0 px-4 pb-1 pt-1 text-base font-bold sm:pt-3">{title}</div>}
        {/* `min-h-0` lets this scroll area shrink below its content when the panel is
            clamped to the visual viewport (keyboard up) — without it the sheet would
            grow past the top of the screen and the title/handle escape off-screen. */}
        <div className={`min-h-0 overflow-y-auto ${tall ? "flex-1" : "max-h-[80vh]"}`}>{children}</div>
      </div>
    </div>
  );
}

// A standard tappable row inside a sheet: leading icon, label (+ optional
// subtitle), optional trailing element. `danger` tints it for destructive items.
export function SheetRow({
  icon,
  label,
  sub,
  trailing,
  danger,
  subWrap,
  onClick,
}: {
  icon?: React.ReactNode;
  label: React.ReactNode;
  sub?: React.ReactNode;
  trailing?: React.ReactNode;
  danger?: boolean;
  // By default the subtitle is a single truncated line (compact menu rows). Set this
  // for explanatory rows whose subtitle is a full sentence that must be read in full —
  // it then wraps across as many lines as it needs instead of cutting off with "…".
  subWrap?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full gap-3 px-4 py-3 text-start text-[0.9375rem] active:bg-black/5 ${subWrap ? "items-start" : "items-center"}`}
      style={danger ? { color: "#ef4444" } : undefined}
    >
      {icon && (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center" style={{ color: danger ? "#ef4444" : "var(--muted)" }}>
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        {sub && (
          <span
            className={`block text-[0.75rem] ${subWrap ? "break-words leading-relaxed" : "truncate"}`}
            style={{ color: "var(--muted)" }}
          >
            {sub}
          </span>
        )}
      </span>
      {trailing}
    </button>
  );
}
