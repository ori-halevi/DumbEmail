"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Sparkles, MessageSquarePlus, Smartphone, Server, ShieldCheck, ChevronLeft, Loader2 } from "lucide-react";
import { api } from "@/lib/client/api";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { formatBytes } from "@/components/AccountDataView";
import { initClientDb, clientAll } from "@/lib/client/db/client-db";
import { displayNameFor } from "@/lib/utils";

// The clean "fresh start" screen. Shown by chats/layout whenever an account has no
// started_at — a brand-new mailbox OR one just reset by "fresh start" (the two are
// deliberately the SAME state). It deliberately does NOT load or stream any mail:
// the whole point is the calm, empty, "nothing is stored, begin when you're ready"
// moment. Pressing start flips the gate and refreshes back into the real app, which
// then runs its normal first sync.
export function StartScreen({
  accountEmail,
  displayName,
}: {
  accountEmail: string;
  displayName: string | null;
}) {
  const router = useRouter();
  const { t } = usePrefs();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(false);
  // The two reassurance numbers: what lives on THIS device (our OPFS store) and the
  // little the server keeps. null while loading.
  const [localBytes, setLocalBytes] = useState<number | null>(null);
  const [serverBytes, setServerBytes] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [local, server] = await Promise.all([measureLocalBytes(), fetchServerBytes()]);
      if (!alive) return;
      setLocalBytes(local);
      setServerBytes(server);
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function start() {
    if (starting) return;
    setStarting(true);
    setError(false);
    try {
      await api.markStarted();
      // Re-render the server layout (now started) → it mounts the real Chats app,
      // whose boot effect runs the first sync. Keep the spinner up across the swap.
      router.refresh();
    } catch {
      setError(true);
      setStarting(false);
    }
  }

  const name = displayNameFor(displayName, accountEmail).split(" ")[0];

  return (
    <div
      className="app-screen mx-auto flex max-w-2xl flex-col items-center justify-center px-6 text-center"
      style={{ background: "var(--chat-panel)" }}
    >
      <div className="flex w-full max-w-sm flex-col items-center">
        {/* Hero mark */}
        <div
          className="mb-5 flex h-20 w-20 items-center justify-center rounded-3xl"
          style={{ background: "var(--accent)", color: "#fff", boxShadow: "0 8px 24px color-mix(in srgb, var(--accent) 35%, transparent)" }}
        >
          <Sparkles className="h-9 w-9" />
        </div>

        <h1 className="text-[1.5rem] font-bold leading-tight">
          {t("start.title", { name })}
        </h1>
        <p className="mt-2 text-[0.9375rem] leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("start.subtitle")}
        </p>

        {/* The "clean" indicator: how little is stored, with a link to the full
            data-transparency view in settings. */}
        <div
          className="mt-7 w-full rounded-2xl p-1"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        >
          <div className="flex">
            <Weight icon={<Smartphone className="h-4 w-4" />} label={t("start.weight.local")} bytes={localBytes} />
            <div className="my-2 w-px shrink-0" style={{ background: "var(--border)" }} />
            <Weight icon={<Server className="h-4 w-4" />} label={t("start.weight.server")} bytes={serverBytes} />
          </div>
          <Link
            href="/settings/data"
            className="flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-[0.75rem] font-medium active:opacity-80"
            style={{ color: "var(--accent)" }}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {t("start.weight.link")}
            <ChevronLeft className="h-3.5 w-3.5" />
          </Link>
        </div>

        <button
          onClick={start}
          disabled={starting}
          className="mt-7 flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-[0.9375rem] font-semibold text-white transition-opacity active:opacity-90 disabled:opacity-70"
          style={{ background: "var(--accent)" }}
        >
          {starting ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              {t("start.starting")}
            </>
          ) : (
            <>
              <MessageSquarePlus className="h-5 w-5" />
              {t("start.cta")}
            </>
          )}
        </button>

        {error && (
          <p className="mt-3 text-[0.8125rem]" style={{ color: "#b91c1c" }}>
            {t("start.failed")}
          </p>
        )}
      </div>
    </div>
  );
}

function Weight({
  icon,
  label,
  bytes,
}: {
  icon: React.ReactNode;
  label: string;
  bytes: number | null;
}) {
  return (
    <div className="flex flex-1 flex-col items-center gap-1 px-3 py-3">
      <span className="flex items-center gap-1.5 text-[0.6875rem] font-medium" style={{ color: "var(--muted)" }}>
        {icon}
        {label}
      </span>
      <span className="text-[1.0625rem] font-bold tabular-nums" dir="ltr">
        {bytes == null ? "…" : formatBytes(bytes)}
      </span>
    </div>
  );
}

// Bytes our OPFS SQLite store physically occupies on this device — the honest
// "what's kept here" figure (just the mail cache, not the PWA shell). Falls back to
// the Storage-estimate API, then 0, if the pragma path isn't available.
async function measureLocalBytes(): Promise<number> {
  try {
    await initClientDb();
    const [pc] = await clientAll<{ page_count: number }>("PRAGMA page_count");
    const [ps] = await clientAll<{ page_size: number }>("PRAGMA page_size");
    const bytes = (pc?.page_count ?? 0) * (ps?.page_size ?? 0);
    if (bytes > 0) return bytes;
  } catch {
    /* fall through to the estimate */
  }
  try {
    const est = await navigator.storage?.estimate?.();
    return est?.usage ?? 0;
  } catch {
    return 0;
  }
}

async function fetchServerBytes(): Promise<number> {
  try {
    const { bytes } = await api.accountStorage();
    return bytes;
  } catch {
    return 0;
  }
}
