"use client";

import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useT } from "@/components/prefs/PrefsProvider";

// A small destructive-confirmation dialog, shared by the topic / group / contact
// deletes. Mirrors ChatScreen's per-message DeleteConfirm: red accent, a body
// that's honest about email ("only on your side"), Back/Esc cancel.
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  confirmIcon,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  /** Glyph on the confirm button. Defaults to the trash can — override it when
   *  the action is serious but isn't a deletion (e.g. leaving a channel), so the
   *  button doesn't promise something is being erased. */
  confirmIcon?: React.ReactNode;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  // While the destructive op is in flight, dismissals must be inert — a backdrop
  // tap / Esc / Back mid-delete would unmount the dialog while the request keeps
  // running, desyncing the UI from the server. Buttons are already disabled.
  const { closing, requestClose } = useAnimatedClose(onCancel);
  const cancel = busy ? () => {} : requestClose;
  useOnEscape(cancel);
  useBackClose(cancel);
  return (
    <div
      className="m-backdrop fixed inset-0 z-[60] flex items-center justify-center p-6"
      style={{ background: "rgba(0,0,0,0.45)" }}
      onClick={cancel}
      data-closing={closing || undefined}
    >
      <div
        className="m-pop w-full max-w-xs rounded-2xl p-4"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
        dir="auto"
      >
        <div className="mb-2 flex items-center gap-2">
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
            style={{ background: "#fee2e2" }}
          >
            <AlertTriangle className="h-5 w-5" style={{ color: "#dc2626" }} />
          </span>
          <span className="text-base font-semibold">{title}</span>
        </div>
        <p className="mb-4 text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
          {body}
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={cancel}
            disabled={busy}
            className="rounded-full px-4 py-1.5 text-sm font-medium disabled:opacity-50"
            style={{ background: "var(--chat-header)" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
            style={{ background: "#dc2626" }}
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              (confirmIcon ?? <Trash2 className="h-4 w-4" />)
            )}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
