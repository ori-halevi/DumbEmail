"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { THEMES, isThemeKey, type ThemeKey } from "@/lib/themes";
import {
  DEFAULT_PREFS,
  LEGACY_THEME_KEY,
  PREFS_COOKIE,
  detectClientLocale,
  dirFor,
  resolveLocale,
  sanitizePrefs,
  type LangPref,
  type Locale,
  type Prefs,
} from "@/lib/prefs/prefs";
import { makeT, type TFunction } from "@/lib/i18n";
import { setFormatLocale } from "@/lib/client/format";
import { api } from "@/lib/client/api";
import { usePathname } from "next/navigation";

interface PrefsCtx {
  prefs: Prefs;
  locale: Locale;
  t: TFunction;
  setLang: (lang: LangPref) => void;
  setTheme: (theme: ThemeKey) => void;
  /** Patch one or more preference fields (persisted to the DB, debounced). */
  update: (patch: Partial<Prefs>) => void;
}

const Ctx = createContext<PrefsCtx | null>(null);

function writeCookie(prefs: Prefs): void {
  try {
    const v = encodeURIComponent(JSON.stringify(prefs));
    document.cookie = `${PREFS_COOKIE}=${v};path=/;max-age=${60 * 60 * 24 * 365};samesite=lax`;
  } catch {
    /* cookies disabled — prefs still live in DB + state */
  }
}

export function PrefsProvider({
  initialPrefs,
  initialLocale,
  children,
}: {
  initialPrefs: Prefs;
  initialLocale: Locale;
  children: React.ReactNode;
}) {
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs ?? DEFAULT_PREFS);
  const [mounted, setMounted] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The latest prefs awaiting their debounced DB save. Held so we can flush it
  // synchronously if the page is hidden/closed before the timer fires —
  // otherwise the save is lost and the next load's getSettings() clobbers the
  // cookie's newer value with the stale DB row.
  const pendingSave = useRef<Prefs | null>(null);
  // Mirror pref changes to other open tabs live (the channel skips the sender,
  // so there's no echo). The DB pull above only runs on mount, so without this
  // a second tab keeps acting on stale prefs until reload — user-visible now
  // that behaviors like Enter-to-send follow the pref on desktop.
  const crossTab = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("de-prefs");
    crossTab.current = ch;
    ch.onmessage = (ev) => {
      const incoming = sanitizePrefs(ev.data);
      if (Object.keys(incoming).length) setPrefs((p) => ({ ...p, ...incoming }));
    };
    return () => {
      crossTab.current = null;
      ch.close();
    };
  }, []);

  // Before mount we MUST render the server-resolved locale so hydration matches;
  // after mount we can resolve "system" against the real browser languages.
  const locale: Locale = mounted
    ? resolveLocale(prefs.lang, detectClientLocale())
    : initialLocale;

  // Reflect locale onto <html> + the date formatter.
  useEffect(() => {
    setFormatLocale(locale);
    document.documentElement.lang = locale;
    document.documentElement.dir = dirFor(locale);
  }, [locale]);

  // Reflect theme onto <html> + the mobile browser chrome color. Re-applied on
  // every route change too: Next's App Router rewrites <meta name="theme-color">
  // back to the STATIC value from the root `viewport` export on each client-side
  // navigation, so without re-stamping here the status bar snaps to the default
  // (light) the moment you leave the first page. We own this tag at runtime —
  // creating it if Next hasn't — so the chrome always tracks the active theme.
  const pathname = usePathname();
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    const tc = THEMES.find((t) => t.key === prefs.theme)?.themeColor;
    if (!tc) return;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", tc);
  }, [prefs.theme, pathname]);

  // Reflect the chat wallpaper onto <html> (drives the [data-wallpaper] presets).
  useEffect(() => {
    document.documentElement.dataset.wallpaper = prefs.chatWallpaper;
  }, [prefs.chatWallpaper]);

  // Keep the cookie in sync so the next server render is flash-free.
  useEffect(() => {
    if (mounted) writeCookie(prefs);
  }, [prefs, mounted]);

  // On mount: migrate the legacy localStorage theme (pre-i18n) and pull the
  // account's saved prefs from the DB (cross-device sync).
  useEffect(() => {
    setMounted(true);
    const hasCookie =
      typeof document !== "undefined" && document.cookie.includes(`${PREFS_COOKIE}=`);
    if (!hasCookie) {
      try {
        const legacy = localStorage.getItem(LEGACY_THEME_KEY);
        if (legacy && isThemeKey(legacy)) setPrefs((p) => ({ ...p, theme: legacy }));
      } catch {
        /* ignore */
      }
    }
    api
      .getSettings()
      .then((r) => {
        const db = sanitizePrefs(r.prefs);
        if (Object.keys(db).length) setPrefs((p) => ({ ...p, ...db }));
      })
      .catch(() => {
        /* not logged in / offline — cookie + defaults are fine */
      });
  }, []);

  // Send the pending prefs now. On page hide/unload we use a keepalive fetch so
  // the request survives the page going away (sendBeacon can't issue a PUT).
  const flushSave = useCallback((onUnload = false) => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const next = pendingSave.current;
    if (!next) return;
    pendingSave.current = null;
    if (onUnload && typeof fetch !== "undefined") {
      fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
        keepalive: true,
      }).catch(() => {});
    } else {
      api.putSettings(next as unknown as Record<string, unknown>).catch(() => {});
    }
  }, []);

  const persist = useCallback(
    (next: Prefs) => {
      pendingSave.current = next;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => flushSave(false), 400);
    },
    [flushSave],
  );

  // Don't lose an in-flight (debounced) save when the tab is backgrounded or
  // closed — flush it immediately.
  useEffect(() => {
    const onPageHide = () => flushSave(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSave(true);
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushSave]);

  const update = useCallback(
    (patch: Partial<Prefs>) => {
      setPrefs((p) => {
        const next = { ...p, ...patch };
        persist(next);
        return next;
      });
      // Receivers sanitize + merge; only the originating tab persists to the DB.
      try {
        crossTab.current?.postMessage(patch);
      } catch {
        /* non-cloneable/closed channel — other tabs catch up on next load */
      }
    },
    [persist],
  );

  const setLang = useCallback((lang: LangPref) => update({ lang }), [update]);
  const setTheme = useCallback((theme: ThemeKey) => update({ theme }), [update]);

  // One-time migration: lift a legacy single signature into the new multi-list
  // so it's editable in Settings (the signature fallback already *applied* it).
  // Runs once after the DB prefs hydrate.
  const migratedSigRef = useRef(false);
  useEffect(() => {
    if (migratedSigRef.current || !mounted) return;
    if (prefs.signatures.length === 0 && prefs.signature.trim()) {
      migratedSigRef.current = true;
      const id =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `sig-${Date.now()}`;
      update({
        signatures: [{ id, name: "", body: prefs.signature.trim() }],
        activeSignatureId: id,
        signature: "",
      });
    }
  }, [mounted, prefs.signatures.length, prefs.signature, update]);

  const t = useMemo(() => makeT(locale), [locale]);
  const value = useMemo<PrefsCtx>(
    () => ({ prefs, locale, t, setLang, setTheme, update }),
    [prefs, locale, t, setLang, setTheme, update],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePrefs(): PrefsCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePrefs must be used within <PrefsProvider>");
  return c;
}

/** Bound translator for the active locale. */
export function useT(): TFunction {
  return usePrefs().t;
}

export function useLocale(): Locale {
  return usePrefs().locale;
}
