"use client";

import { createPortal } from "react-dom";
import { useFloating } from "@/components/util/useFloating";

export type ContextMenuItem = {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  onClick: () => void;
};

// A small right-click / "⋮ more" action menu, anchored to an element the caller
// owns (e.g. a message bubble's ⋮ button). Reuses useFloating for positioning +
// dismiss-on-outside / Escape / scroll, so it behaves exactly like the reaction
// picker. The desktop-native equivalent of the touch long-press action bar.
export function ContextMenu({
  open,
  onClose,
  anchorRef,
  items,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  items: ContextMenuItem[];
}) {
  const { floatingRef, coords, mounted } = useFloating(open, onClose, anchorRef);
  if (!open || !mounted) return null;

  return createPortal(
    <div
      ref={floatingRef}
      role="menu"
      className="fixed z-[100] min-w-44 overflow-hidden rounded-xl py-1 shadow-lg"
      style={{
        top: coords?.top ?? 0,
        left: coords?.left ?? 0,
        visibility: coords ? "visible" : "hidden",
        background: "var(--chat-panel)",
        border: "1px solid var(--border)",
      }}
    >
      {items.map((it, i) => (
        <button
          key={i}
          role="menuitem"
          onClick={() => {
            onClose();
            it.onClick();
          }}
          className="flex w-full items-center gap-3 px-3.5 py-2 text-start text-[0.875rem] transition-colors hover:bg-black/5"
          style={it.danger ? { color: "#ef4444" } : undefined}
        >
          {it.icon && (
            <span
              className="flex h-4 w-4 shrink-0 items-center justify-center"
              style={{ color: it.danger ? "#ef4444" : "var(--muted)" }}
            >
              {it.icon}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate font-medium">{it.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
