"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Megaphone, Bot } from "lucide-react";
import { displayNameFor } from "@/lib/utils";

// Wherever the UI shows a friendly name *derived* from an email address (a
// prettified local-part, a header display-name, or a first-name shorthand), the
// full identity behind it is hidden. This wraps that name so the real address —
// and the full display name — surface on demand: on hover for a mouse, on tap
// for touch (where there's no hover). The bubble is portaled to <body> so it's
// never clipped by a truncating row or an overflow-hidden scroll area.

type Props = {
  /** The address — the core "full info" we reveal. */
  email: string | null | undefined;
  /** A real/header name if known; falls back to one derived from the email. */
  name?: string | null;
  /** An optional sender-type glyph in the bubble (channel / bot). */
  senderType?: "person" | "channel" | "bot";
  className?: string;
  dir?: "rtl" | "ltr" | "auto";
  children: React.ReactNode;
};

export function ContactTooltip({ email, name, senderType, className, dir, children }: Props) {
  const addr = (email ?? "").trim();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  // The kind of pointer that started the current interaction — decides whether a
  // click means "reveal" (touch: no hover available) or "let the click through"
  // (mouse: hover already revealed it, and the name may sit inside a link/row).
  const pointerKind = useRef<string>("mouse");
  const pinned = useRef(false);

  useEffect(() => setMounted(true), []);

  // Measure once the bubble is in the DOM, preferring to sit above the name and
  // flipping below when there isn't room; clamp horizontally to the viewport.
  // It stays visibility:hidden until positioned, so there's no flash of the
  // bubble at the wrong spot before this runs.
  useEffect(() => {
    if (!open) return;
    const t = triggerRef.current;
    const b = bubbleRef.current;
    if (!t || !b) return;
    const tr = t.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const gap = 8;
    const pad = 8;
    let top = tr.top - gap - br.height;
    if (top < pad) top = tr.bottom + gap;
    let left = tr.left + tr.width / 2 - br.width / 2;
    left = Math.max(pad, Math.min(left, window.innerWidth - br.width - pad));
    setCoords({ top, left });
  }, [open]);

  // While open, dismiss on Escape, on a tap/click outside, and on scroll/resize
  // (a fixed bubble would otherwise drift away from its anchor).
  useEffect(() => {
    if (!open) return;
    const close = () => {
      pinned.current = false;
      setOpen(false);
      setCoords(null);
    };
    const onDocPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || bubbleRef.current?.contains(target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDocPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDocPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  // No address → nothing extra to reveal; render the text untouched.
  if (!addr) {
    return (
      <span className={className} dir={dir}>
        {children}
      </span>
    );
  }

  const fullName = displayNameFor(name ?? null, addr);
  const showName = fullName && fullName.toLowerCase() !== addr.toLowerCase();

  function openHover() {
    if (pointerKind.current === "touch") return; // touch reveals on tap, not enter
    setOpen(true);
  }
  function closeHover() {
    if (pinned.current) return; // a tap-pinned bubble stays until dismissed
    setOpen(false);
    setCoords(null);
  }
  function onClick(e: React.MouseEvent) {
    // Touch/pen: there's no hover, so a tap is the reveal — and it must not also
    // fire the underlying row/link navigation. Mouse: leave the click alone.
    if (pointerKind.current === "mouse") return;
    e.preventDefault();
    e.stopPropagation();
    pinned.current = !open;
    setOpen((v) => !v);
    if (open) setCoords(null);
  }

  return (
    <>
      <span
        ref={triggerRef}
        className={`id-name${className ? ` ${className}` : ""}`}
        dir={dir}
        onPointerDown={(e) => (pointerKind.current = e.pointerType || "mouse")}
        onMouseEnter={openHover}
        onMouseLeave={closeHover}
        onClick={onClick}
      >
        {children}
      </span>
      {open &&
        mounted &&
        createPortal(
          <div
            ref={bubbleRef}
            role="tooltip"
            className="m-pop fixed z-[100] max-w-[min(20rem,90vw)] rounded-lg px-3 py-2 text-xs shadow-lg"
            style={{
              top: coords?.top ?? 0,
              left: coords?.left ?? 0,
              visibility: coords ? "visible" : "hidden",
              background: "var(--chat-panel)",
              border: "1px solid var(--border)",
              color: "var(--fg)",
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {showName && (
              <div className="flex items-center gap-1 font-semibold leading-tight" dir="auto">
                {senderType === "channel" && (
                  <Megaphone className="h-3 w-3 shrink-0" style={{ color: "var(--muted)" }} />
                )}
                {senderType === "bot" && (
                  <Bot className="h-3 w-3 shrink-0" style={{ color: "var(--muted)" }} />
                )}
                <span className="break-words">{fullName}</span>
              </div>
            )}
            <div
              className={`select-text break-all leading-tight${showName ? " mt-0.5" : ""}`}
              dir="ltr"
              style={{ color: showName ? "var(--muted)" : "var(--fg)" }}
            >
              {addr}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
