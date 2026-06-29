"use client";

import { AlertCircle, AlertTriangle, CheckCircle, Info, X } from "lucide-react";
import { useToasts, dismissToast, type ToastKind } from "@/lib/client/toast";

// The app-wide toast stack — slim bars under the header (like the ConnectionBanner),
// one per active toast. Errors (something abnormal) are red, warnings (a mistake the
// user made) amber, success green, info neutral. Auto-dismiss is handled by the
// store; each bar also has a ✕ and an optional one-tap action.
const STYLE: Record<ToastKind, { bg: string; Icon: typeof AlertCircle }> = {
  error: { bg: "#dc2626", Icon: AlertCircle },
  warning: { bg: "#d97706", Icon: AlertTriangle },
  success: { bg: "#059669", Icon: CheckCircle },
  info: { bg: "#475569", Icon: Info },
};

export function Toaster() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="flex flex-col">
      {toasts.map((toast) => {
        const { bg, Icon } = STYLE[toast.kind];
        return (
          <div
            key={toast.id}
            className="flex items-center gap-2 px-3 py-1.5 text-[0.75rem] font-medium text-white"
            style={{ background: bg }}
            role={toast.kind === "error" || toast.kind === "warning" ? "alert" : "status"}
            aria-live={toast.kind === "error" ? "assertive" : "polite"}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1" dir="auto">
              {toast.message}
            </span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action!.run();
                  dismissToast(toast.id);
                }}
                className="shrink-0 rounded px-2 py-0.5 font-semibold underline underline-offset-2"
              >
                {toast.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="סגור"
              className="shrink-0 opacity-80 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
