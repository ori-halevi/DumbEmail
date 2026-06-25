"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";

// In-theme error boundary — a thrown error in any page (e.g. a transient
// session/DB hiccup in a force-dynamic server component) lands here instead of
// Next's bare English crash screen, with Retry + a route back into the app.
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useT();
  const router = useRouter();

  useEffect(() => {
    // Surface the cause for debugging without leaking it into the UI.
    console.error(error);
  }, [error]);

  return (
    <div
      className="app-screen flex flex-col items-center justify-center px-6 text-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <div
        className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl"
        style={{ background: "#fee2e2" }}
      >
        <AlertTriangle className="h-8 w-8" style={{ color: "#dc2626" }} />
      </div>
      <h1 className="text-xl font-bold">{t("error.title")}</h1>
      <p className="mt-2 max-w-xs text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
        {t("error.body")}
      </p>
      <div className="mt-5 flex items-center gap-2">
        <button
          onClick={reset}
          className="flex h-11 items-center justify-center rounded-xl px-5 text-sm font-semibold text-white"
          style={{ background: "var(--accent)" }}
        >
          {t("common.retry")}
        </button>
        <button
          onClick={() => router.push("/chats")}
          className="flex h-11 items-center justify-center rounded-xl px-5 text-sm font-medium"
          style={{ border: "1px solid var(--border)" }}
        >
          {t("error.home")}
        </button>
      </div>
    </div>
  );
}
