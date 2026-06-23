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

  // Reflect theme onto <html> + the mobile browser chrome color.
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    const tc = THEMES.find((t) => t.key === prefs.theme)?.themeColor;
    if (meta && tc) meta.setAttribute("content", tc);
  }, [prefs.theme]);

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

  const persist = useCallback((next: Prefs) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api.putSettings(next as unknown as Record<string, unknown>).catch(() => {});
    }, 400);
  }, []);

  const update = useCallback(
    (patch: Partial<Prefs>) =>
      setPrefs((p) => {
        const next = { ...p, ...patch };
        persist(next);
        return next;
      }),
    [persist],
  );

  const setLang = useCallback((lang: LangPref) => update({ lang }), [update]);
  const setTheme = useCallback((theme: ThemeKey) => update({ theme }), [update]);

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
