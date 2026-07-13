"use client";

import { useEffect, useRef, useState } from "react";
import { useBackClose } from "@/components/util/useBackClose";

// Anchored floating panel: position a portaled panel next to a trigger, CLAMPED
// to the viewport so it never hides off the screen edges, and dismiss it on an
// outside pointer / Escape / scroll / resize. Mirrors ContactTooltip's logic,
// reusable for any popover (the ⋮ action menu, tooltips, …). Portal the panel to
// <body> with `position:fixed` + the returned coords; keep it
// `visibility:hidden` until `coords` exists so there's no flash at the wrong spot.
export function useFloating<A extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose: () => void,
  // Optionally anchor to an element the caller already has a ref to (e.g. a
  // context menu anchored to a ⋮ button) instead of the internal ref.
  externalAnchorRef?: React.RefObject<A | null>,
) {
  const internalAnchorRef = useRef<A | null>(null);
  const anchorRef = externalAnchorRef ?? internalAnchorRef;
  const floatingRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  // Keep the latest onClose without re-subscribing the listeners every render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => setMounted(true), []);

  // The device/browser Back button dismisses the popover too (like tap-outside),
  // rather than navigating away from the page.
  useBackClose(() => onCloseRef.current(), open);

  // Measure once the panel is in the DOM: prefer above the anchor, flip below
  // when there's no room, and clamp horizontally to the viewport.
  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const a = anchorRef.current;
    const f = floatingRef.current;
    if (!a || !f) return;
    const ar = a.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    const gap = 6;
    const pad = 8;
    let top = ar.top - gap - fr.height;
    if (top < pad) top = ar.bottom + gap;
    let left = ar.left + ar.width / 2 - fr.width / 2;
    left = Math.max(pad, Math.min(left, window.innerWidth - fr.width - pad));
    setCoords({ top, left });
  }, [open]);

  // Dismiss on outside pointer / Escape / scroll / resize (a fixed panel would
  // otherwise drift away from its anchor).
  useEffect(() => {
    if (!open) return;
    const close = () => onCloseRef.current();
    const onDocPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || floatingRef.current?.contains(t)) return;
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

  return { anchorRef, floatingRef, coords, mounted };
}
