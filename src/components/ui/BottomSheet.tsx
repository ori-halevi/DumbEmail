"use client";

import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";

// The app's standard modal idiom: a dimmed backdrop with a panel that slides up
// from the bottom (WhatsApp/Telegram-style). Tap outside, Esc, or the device
// Back button to dismiss.
export function BottomSheet({
  onClose,
  title,
  children,
}: {
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
}) {
  useOnEscape(onClose);
  useBackClose(onClose);
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <div
        className="relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {title && <div className="px-4 pb-1 pt-3 text-base font-bold">{title}</div>}
        <div className="max-h-[80vh] overflow-y-auto">{children}</div>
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
  onClick,
}: {
  icon?: React.ReactNode;
  label: React.ReactNode;
  sub?: React.ReactNode;
  trailing?: React.ReactNode;
  danger?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-start text-[15px] active:bg-black/5"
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
          <span className="block truncate text-[12px]" style={{ color: "var(--muted)" }}>
            {sub}
          </span>
        )}
      </span>
      {trailing}
    </button>
  );
}
