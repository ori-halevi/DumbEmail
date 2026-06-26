"use client";

import { useRef, type RefObject } from "react";
import { PanelLeftClose } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";

// The draggable seam between two desktop panes. It renders as a 1px hairline with
// a wider invisible grab strip, so a mouse can grab it comfortably without a fat
// visible bar. Dragging resizes the pane on its inline-START side (the column it
// trails); double-click resets that column to its default width. Direction-aware:
// the app runs RTL, where the leading column sits on the right, so we measure the
// pointer against the correct edge of the pane rather than a raw delta.
//
// When `onCollapse` is given it also hosts a small chevron button at the top — the
// affordance that folds the full contacts list back down to the icon rail.
export function PaneDivider({
  paneRef,
  min,
  max,
  onResize,
  onReset,
  onCollapse,
  collapseLabel,
}: {
  paneRef: RefObject<HTMLDivElement | null>;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onReset: () => void;
  onCollapse?: () => void;
  // Tooltip/aria for the collapse chevron; defaults to the "collapse list" copy.
  collapseLabel?: string;
}) {
  const t = useT();
  // Cached at pointer-down so we don't re-read layout on every move. `last` holds
  // the most recent width so we can commit it to React state once, on release.
  const drag = useRef<{ rtl: boolean; last: number } | null>(null);

  function widthFromPointer(clientX: number) {
    const el = paneRef.current;
    if (!el || !drag.current) return null;
    const rect = el.getBoundingClientRect();
    // RTL: the pane's leading edge is on the right, so width grows as the pointer
    // moves left (rect.right − x). LTR: width is x − rect.left.
    const raw = drag.current.rtl ? rect.right - clientX : clientX - rect.left;
    return Math.max(min, Math.min(max, raw));
  }

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget as Element).direction === "rtl";
    drag.current = { rtl, last: paneRef.current?.getBoundingClientRect().width ?? min };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    // While dragging, lock the cursor + kill text selection app-wide.
    document.body.classList.add("col-resizing");
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    const w = widthFromPointer(e.clientX);
    if (w == null) return;
    // Resize imperatively during the drag so the heavy list panes don't re-render
    // 60×/sec; the final width is committed to persisted state on release.
    drag.current.last = w;
    if (paneRef.current) paneRef.current.style.width = `${w}px`;
  }

  function endDrag(e: React.PointerEvent) {
    if (!drag.current) return;
    const { last } = drag.current;
    drag.current = null;
    try {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    document.body.classList.remove("col-resizing");
    onResize(last);
  }

  return (
    <div className="relative shrink-0" style={{ width: 1, background: "var(--border)" }}>
      {/* Wide invisible grab strip, centred on the hairline. */}
      <div
        role="separator"
        aria-orientation="vertical"
        title={t("desktop.resizeHint")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onReset}
        className="pane-divider absolute inset-y-0 z-10"
        style={{ insetInlineStart: -4, width: 9, cursor: "col-resize" }}
      />
      {onCollapse && (
        <button
          onClick={onCollapse}
          title={collapseLabel ?? t("desktop.collapseList")}
          aria-label={collapseLabel ?? t("desktop.collapseList")}
          className="absolute z-20 flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition-colors hover:bg-black/5"
          style={{
            top: 10,
            insetInlineStart: -12,
            background: "var(--chat-panel)",
            border: "1px solid var(--border)",
            color: "var(--muted)",
          }}
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
