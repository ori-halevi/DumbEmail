"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Sparkles, MessageSquarePlus, Smartphone, Server, ShieldCheck, ChevronLeft, Loader2, Check, Globe } from "lucide-react";
import { api } from "@/lib/client/api";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { Flag } from "@/components/ui/Flag";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { formatBytes } from "@/components/AccountDataView";
import { initClientDb, clientAll } from "@/lib/client/db/client-db";
import { displayNameFor } from "@/lib/utils";
import { THEMES, type ThemeKey, type ThemeMeta } from "@/lib/themes";
import type { LangPref } from "@/lib/prefs/prefs";

// Languages offered on the welcome screen, mirroring Settings. "system" follows
// the device/browser language (the default) and shows a globe instead of a flag.
const LANGS: LangPref[] = ["system", "he", "en"];
const LANG_FLAG: Record<LangPref, "il" | "us" | null> = { system: null, he: "il", en: "us" };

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
  const { t, prefs, setTheme, setLang, locale } = usePrefs();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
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
    // Column shell: a scrollable content area + a pinned action footer, so the
    // primary "start" button is ALWAYS visible no matter how tall the content
    // (the theme gallery pushes it below the fold on shorter screens otherwise).
    <div
      className="app-screen relative flex w-full flex-col"
      style={{ background: "var(--chat-panel)" }}
    >
      {/* Language switch — a single discreet globe pinned in the top corner, so the
          canvas below stays clean. A globe (not a flag/word) reads as "language" to
          a newcomer no matter which tongue the screen is currently in. Tapping it
          opens the same bottom sheet used everywhere else in the app. */}
      <button
        type="button"
        onClick={() => setLangOpen(true)}
        aria-label={t("settings.language")}
        className="absolute end-4 top-[max(0.875rem,env(safe-area-inset-top))] z-10 flex h-9 items-center gap-1.5 rounded-full px-2.5 transition-transform active:scale-95"
        style={{
          border: "1px solid var(--border)",
          background: "color-mix(in srgb, var(--chat-bg) 75%, transparent)",
          backdropFilter: "blur(8px)",
          WebkitBackdropFilter: "blur(8px)",
        }}
      >
        <Globe className="h-4 w-4" style={{ color: "var(--muted)" }} />
        {/* The currently-active locale's flag, so the control still shows state at a
            glance even though "system" has no flag of its own. */}
        <Flag code={locale === "he" ? "il" : "us"} className="h-[13px] w-[18px] rounded-[2px]" />
      </button>

      {/* Full-width scroll area (no padding here → the scrollbar hugs the window
          edge, so nothing reads as a narrow centred column). Horizontal padding
          lives on the inner content instead. The big bottom padding lets the last
          theme card scroll clear of the floating button below. */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col items-center justify-center px-6 pb-32 pt-14 text-center">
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

          {/* Theme gallery — pick the app's look right here, and watch the whole
              screen re-skin live. setTheme persists to the cookie + DB just like
              Settings, so the choice carries into the app once they start. */}
          <ThemeGallery
            selected={prefs.theme}
            onPick={setTheme}
            tIn={t("start.theme.in")}
            tOut={t("start.theme.out")}
            title={t("start.theme.title")}
            hint={t("start.theme.hint")}
            label={(key) => t(`theme.${key}`)}
          />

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
        </div>
      </div>

      {/* Floating action overlay — laid OVER the scroll area (absolute), so the
          content scrolls freely underneath it and nothing is permanently hidden.
          pointer-events-none lets touches/scroll pass through the faded scrim;
          only the button itself captures. A soft gradient (transparent → panel)
          melts the content out with no hard edge, and the button's own coloured
          shadow lifts it off the surface so it reads as floating, not boxed. */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-14"
        style={{
          background:
            "linear-gradient(to top, var(--chat-panel) 56%, color-mix(in srgb, var(--chat-panel) 55%, transparent) 80%, transparent)",
        }}
      >
        <div className="pointer-events-auto mx-auto w-full max-w-md">
          <button
            onClick={start}
            disabled={starting}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-[0.9375rem] font-semibold text-white transition-transform active:scale-[0.98] disabled:opacity-70"
            style={{
              background: "var(--accent)",
              boxShadow: "0 10px 28px color-mix(in srgb, var(--accent) 42%, transparent)",
            }}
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
            <p className="mt-3 text-center text-[0.8125rem]" style={{ color: "#b91c1c" }}>
              {t("start.failed")}
            </p>
          )}
        </div>
      </div>

      {/* Language sheet — opened by the corner globe. Same idiom and rows as the
          Settings/profile language picker, so the choice feels native to the app. */}
      {langOpen && (
        <BottomSheet onClose={() => setLangOpen(false)} title={t("settings.language")}>
          <ul className="mx-3 mb-2 overflow-hidden rounded-2xl" style={{ background: "var(--chat-bg)" }}>
            {LANGS.map((l, i) => {
              const selected = prefs.lang === l;
              const flag = LANG_FLAG[l];
              return (
                <li key={l} style={i > 0 ? { borderTop: "1px solid var(--border)" } : undefined}>
                  <SheetRow
                    icon={
                      flag ? (
                        <Flag code={flag} className="h-[18px] w-6" />
                      ) : (
                        <Globe className="h-5 w-5" style={{ color: "var(--muted)" }} />
                      )
                    }
                    label={t(`lang.${l}`)}
                    trailing={selected ? <Check className="h-5 w-5" style={{ color: "var(--accent)" }} /> : undefined}
                    onClick={() => {
                      setLang(l);
                      setLangOpen(false);
                    }}
                  />
                </li>
              );
            })}
          </ul>
        </BottomSheet>
      )}
    </div>
  );
}

// The little "pick your look" gallery on the welcome screen. Each card paints a
// faithful mock chat in its OWN palette (so you see all four at once), and a tap
// applies it instantly — the surrounding screen re-skins live.
function ThemeGallery({
  selected,
  onPick,
  tIn,
  tOut,
  title,
  hint,
  label,
}: {
  selected: ThemeKey;
  onPick: (key: ThemeKey) => void;
  tIn: string;
  tOut: string;
  title: string;
  hint: string;
  label: (key: ThemeKey) => string;
}) {
  return (
    <section className="mt-8 w-full">
      <h2 className="text-[0.9375rem] font-semibold">{title}</h2>
      <p className="mt-1 text-[0.75rem]" style={{ color: "var(--muted)" }}>
        {hint}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {THEMES.map((th) => (
          <ThemePreviewCard
            key={th.key}
            theme={th}
            selected={selected === th.key}
            onPick={() => onPick(th.key)}
            tIn={tIn}
            tOut={tOut}
            label={label(th.key)}
          />
        ))}
      </div>
    </section>
  );
}

function ThemePreviewCard({
  theme,
  selected,
  onPick,
  tIn,
  tOut,
  label,
}: {
  theme: ThemeMeta;
  selected: boolean;
  onPick: () => void;
  tIn: string;
  tOut: string;
  label: string;
}) {
  const p = theme.preview;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={selected}
      aria-label={label}
      className="group flex flex-col gap-2 rounded-2xl p-1.5 text-start transition-transform active:scale-[0.98]"
      style={{
        background: "var(--chat-bg)",
        border: `2px solid ${selected ? "var(--accent)" : "var(--border)"}`,
      }}
    >
      {/* The mock chat — a tiny, self-contained phone screen in this theme. */}
      <div
        className="relative overflow-hidden rounded-xl"
        style={{ background: p.bg, border: `1px solid ${p.border}` }}
      >
        {/* header bar: avatar + two skeleton lines */}
        <div className="flex items-center gap-1.5 px-2 py-1.5" style={{ background: p.header }}>
          <span className="h-4 w-4 shrink-0 rounded-full" style={{ background: p.accent }} />
          <span className="flex flex-col gap-1">
            <span className="block h-1.5 w-10 rounded-full" style={{ background: p.fg, opacity: 0.85 }} />
            <span className="block h-1 w-6 rounded-full" style={{ background: p.muted }} />
          </span>
        </div>
        {/* canvas: faint dotted wallpaper + two bubbles */}
        <div
          className="flex flex-col gap-1.5 px-2 py-2.5"
          style={{
            backgroundImage: `radial-gradient(circle, color-mix(in srgb, ${p.fg} 7%, transparent) 1px, transparent 1.2px)`,
            backgroundSize: "10px 10px",
          }}
        >
          <span
            className="max-w-[80%] self-start rounded-lg rounded-es-sm px-2 py-1 text-[0.625rem] leading-none"
            style={{ background: p.bubbleIn, color: p.fg, border: `1px solid ${p.border}` }}
          >
            {tIn}
          </span>
          <span
            className="max-w-[85%] self-end rounded-lg rounded-ee-sm px-2 py-1 text-[0.625rem] leading-none"
            style={{ background: p.bubbleOut, color: p.onBubbleOut }}
          >
            {tOut}
          </span>
        </div>
        {/* selected check badge, in the theme's own accent so it reads on any card */}
        {selected && (
          <span
            className="absolute end-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full"
            style={{ background: p.accent, color: "#fff" }}
          >
            <Check className="h-2.5 w-2.5" strokeWidth={3} />
          </span>
        )}
      </div>
      {/* label row, in the ACTIVE theme's colours (it sits on the screen, not the card) */}
      <span className="flex items-center justify-between px-1 pb-0.5">
        <span className="truncate text-[0.75rem] font-medium">{label}</span>
        {selected && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />}
      </span>
    </button>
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
