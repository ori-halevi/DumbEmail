import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";

// The top bar shown while a chat list is being multi-selected: a ✕ to leave, the
// running count, and a slot for the screen's bulk actions. Each screen (contacts,
// topics, messages) supplies its own <SelectionAction> buttons as children so the
// chrome stays identical app-wide while the action set stays per-screen flexible.
export function SelectionBar({
  count,
  onCancel,
  children,
}: {
  count: number;
  onCancel: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div
      className="m-fade flex items-center gap-1 px-2 py-2"
      style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
    >
      <SelectionAction onClick={onCancel} label={t("chat.cancelSelection")} icon={<X className="h-5 w-5" />} />
      <span className="flex-1 ps-1 text-sm font-semibold tabular-nums">
        {t("chat.selectedCount", { count })}
      </span>
      {children}
    </div>
  );
}

// A round icon button for the selection bar. Pass a fully-styled icon node (e.g. a
// red Trash2 for destructive actions); disabled dims it.
export function SelectionAction({
  onClick,
  label,
  icon,
  disabled = false,
}: {
  onClick: () => void;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10 disabled:opacity-40"
    >
      {icon}
    </button>
  );
}
