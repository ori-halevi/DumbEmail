"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { initClientDb } from "@/lib/client/db/client-db";
import { useT } from "@/components/prefs/PrefsProvider";
import { isNativeShell } from "@/lib/client/shell";

// The OPFS SAHPool VFS is EXCLUSIVE per file: only ONE tab can hold the local DB at
// a time (a SharedWorker would lift this, but that's deferred). Without this banner a
// second tab fails its first query with a generic worker error and the screen just
// sits broken with no explanation. Probe the DB once on mount; if it's locked, say so
// plainly and offer a reload (after the user closes the other tab). Any OTHER init
// failure (e.g. a browser with no OPFS support) shows the worker's own message, which
// is already actionable. Renders nothing on success — the common path.
export function OpfsLockBanner() {
  const t = useT();
  const [state, setState] = useState<{ locked: boolean; detail: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    initClientDb().then(
      () => {
        if (!cancelled) setState(null);
      },
      (e: unknown) => {
        if (cancelled) return;
        const detail = e instanceof Error ? e.message : String(e);
        setState({ locked: /locked by another/i.test(detail), detail });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state) return null;

  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-[100] flex items-start gap-3 px-4 py-3 shadow-lg"
      style={{ background: "var(--danger, #b91c1c)", color: "#fff" }}
    >
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">
          {state.locked
            ? t(isNativeShell() ? "opfsLock.titleNative" : "opfsLock.title")
            : t("opfsLock.errorTitle")}
        </p>
        <p className="mt-0.5 text-xs opacity-90">
          {state.locked
            ? t(isNativeShell() ? "opfsLock.bodyNative" : "opfsLock.body")
            : state.detail}
        </p>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="shrink-0 rounded-md bg-white/20 px-3 py-1.5 text-xs font-medium hover:bg-white/30"
      >
        {t(isNativeShell() ? "opfsLock.reloadNative" : "opfsLock.reload")}
      </button>
    </div>
  );
}
