"use client";

import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle, Info, Loader2, X } from "lucide-react";
import { useToasts, dismissToast, type Toast, type ToastKind } from "@/lib/client/toast";
import { useT } from "@/components/prefs/PrefsProvider";

// The app-wide toast stack — slim bars under the header (like the ConnectionBanner),
// one per active toast. Errors (something abnormal) are red, warnings (a mistake the
// user made) amber, success green, info neutral, progress a spinning neutral bar
// (an action running in the background — the user keeps using the app meanwhile).
// Auto-dismiss is handled by the store; each bar also has a ✕ and an optional
// one-tap action.
const STYLE: Record<ToastKind, { bg: string; Icon: typeof AlertCircle; spin?: boolean }> = {
  error: { bg: "#dc2626", Icon: AlertCircle },
  warning: { bg: "#d97706", Icon: AlertTriangle },
  success: { bg: "#059669", Icon: CheckCircle },
  info: { bg: "#475569", Icon: Info },
  progress: { bg: "#475569", Icon: Loader2, spin: true },
};

export function Toaster() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="flex flex-col">
      {toasts.map((toast) => (
        <ToastBar key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

// One bar — slides + fades down into place on mount (a small, satisfying entrance).
function ToastBar({ toast }: { toast: Toast }) {
  const t = useT();
  const { bg, Icon, spin } = STYLE[toast.kind];
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 text-[0.75rem] font-medium text-white"
      style={{
        background: bg,
        transform: shown ? "translateY(0)" : "translateY(-100%)",
        opacity: shown ? 1 : 0,
        transition: "transform 220ms ease, opacity 220ms ease",
      }}
      role={toast.kind === "error" || toast.kind === "warning" ? "alert" : "status"}
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0${spin ? " animate-spin" : ""}`} />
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
        aria-label={t("common.close")}
        className="shrink-0 opacity-80 hover:opacity-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
