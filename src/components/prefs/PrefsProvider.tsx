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
import { nativeSend } from "@/lib/client/native-channel";
import { syncSystemBars } from "@/lib/client/native-system-bars";
import { installDebugApi } from "@/lib/client/debug-api";
import { suppressErrorToasts } from "@/lib/client/toast";
import {
  DEFAULT_PREFS,
  DEVICE_PREFS_KEY,
  LEGACY_THEME_KEY,
  PREFS_COOKIE,
  accountScoped,
  deviceScoped,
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
import { writePrefsCookie } from "@/lib/client/prefs-cookie";
import { usePathname, useRouter } from "next/navigation";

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

/**
 * Keep a durable copy of the DEVICE half (theme, language, sync cadence — see
 * DEVICE_PREF_KEYS).
 *
 * The cookie is the one the SERVER reads, so it has to exist for the first paint
 * to be right; but Safari caps a script-set cookie at seven days, and these
 * settings have nowhere else to live now that they no longer go to the database.
 * Without this, an iPhone would quietly revert to the default theme every week.
 */
function saveDevicePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(deviceScoped(prefs)));
  } catch {
    /* private mode / storage full — the cookie still covers the common case */
  }
}

function loadDevicePrefs(): Partial<Prefs> {
  try {
    const raw = localStorage.getItem(DEVICE_PREFS_KEY);
    return raw ? deviceScoped(sanitizePrefs(JSON.parse(raw))) : {};
  } catch {
    return {};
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
  const pendingSave = useRef<Partial<Prefs> | null>(null);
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
    // And tell the Android shell, which draws notifications from its OWN string
    // resources and would otherwise pick them by the PHONE's language: an app
    // set to Hebrew on an English phone notified in English, every time mail
    // arrived. Sent on every load as well as on every change, so a reload or a
    // navigation can never leave the shell on a stale answer — the same shape
    // as the font-scale handshake, and for the same reason.
    //
    // `locale`, never the raw "system": this resolves it the way the APP does,
    // and the app falls back to Hebrew where Android's own fallback is English.
    nativeSend(`lang:${locale}`);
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
    // And the Android shell's own bars, which that meta tag cannot reach: in a
    // WebView there is no browser chrome for it to colour. Without this the
    // status and navigation strips stay DumbEmail blue under every theme.
    syncSystemBars(tc);
  }, [prefs.theme, pathname]);

  // Reflect the chat wallpaper onto <html> (drives the [data-wallpaper] presets).
  useEffect(() => {
    document.documentElement.dataset.wallpaper = prefs.chatWallpaper;
  }, [prefs.chatWallpaper]);

  // Keep the cookie in sync so the next server render is flash-free, and the
  // device half durable beside it.
  useEffect(() => {
    if (!mounted) return;
    writePrefsCookie(prefs);
    saveDevicePrefs(prefs);
  }, [prefs, mounted]);

  /**
   * Pull the mailbox's own preferences.
   *
   * `adoptLegacy` is the one-time migration. Before preferences had a scope,
   * the theme and the language lived in the account row; now the row is only
   * read for them when this device has nothing of its own — a fresh install for
   * an existing user, or a browser whose cookie lapsed. Without it they would
   * land on the default theme in the default language with their real choices
   * sitting unreachable in the database.
   */
  const pullAccountPrefs = useCallback((hasLocalDevicePrefs: boolean) => {
    // SILENCED, because this call is EXPECTED to fail before sign-in and the
    // failure is already handled below by falling back to the cookie.
    //
    // This provider mounts on the login screen, where there is no session yet,
    // so /api/settings answers 401 {error:"לא מחובר"} — and the request layer
    // toasts every non-2xx app-wide. Signing in is a CLIENT navigation
    // (LoginForm's router.replace), so the toast layer is never remounted and
    // those two red banners — "לא מחובר" and "שגיאה (401)" — rode straight into
    // the chat list. Seconds after a brand-new user handed us their mail
    // password, the first thing the app showed them was two errors about
    // something it had already recovered from.
    //
    // Invisible on any existing install, because there is always a session.
    // Found 2026-11-26 by installing the signed release on a real phone, which
    // forces the one path nothing else takes: a first run.
    suppressErrorToasts(() =>
      api
      .getSettings()
      .then((r) => {
        // ACCOUNT half only. The server already filters, but doing it here too
        // means a stale row written before the split cannot reach back and
        // change this device's theme on the next load.
        const db = accountScoped(sanitizePrefs(r.prefs));
        const legacy = hasLocalDevicePrefs
          ? {}
          : deviceScoped(sanitizePrefs(r.legacyDevice ?? {}));
        const merged = { ...legacy, ...db };
        if (Object.keys(merged).length) setPrefs((p) => ({ ...p, ...merged }));
      })
      .catch(() => {
        /* not logged in / offline — cookie + defaults are fine */
      }),
    );
  }, []);

  // The settings pull above runs once, on mount. Signing in is a CLIENT
  // navigation (LoginForm router.replace), so this provider is never remounted
  // and would otherwise serve the new mailbox the previous one's defaults for
  // the rest of the session — which, combined with a full-account-half write,
  // is how a saved signature got overwritten by an empty one.
  useEffect(() => {
    const onAccountChanged = () => pullAccountPrefs(true);
    window.addEventListener("de:account-changed", onAccountChanged);
    return () => window.removeEventListener("de:account-changed", onAccountChanged);
  }, [pullAccountPrefs]);

  // On mount: work out whether this DEVICE already has preferences of its own,
  // restore them if the cookie has gone, and then pull the mailbox's half.
  useEffect(() => {
    setMounted(true);
    const hasCookie =
      typeof document !== "undefined" && document.cookie.includes(`${PREFS_COOKIE}=`);
    // Does anything on this device already say what the user wants it to look
    // like? If so, the account row's pre-split copy must not override it.
    let hasDevicePrefs = hasCookie;
    if (!hasCookie) {
      // The cookie is gone — expired (Safari gives script-set cookies a week) or
      // cleared. The device half is still in localStorage, so restore it rather
      // than letting the server's defaults stand; the write-back effect above
      // re-creates the cookie, so the next server render is right again too.
      const device = loadDevicePrefs();
      if (Object.keys(device).length) {
        setPrefs((p) => ({ ...p, ...device }));
        hasDevicePrefs = true;
      } else {
        try {
          const legacy = localStorage.getItem(LEGACY_THEME_KEY);
          if (legacy && isThemeKey(legacy)) {
            setPrefs((p) => ({ ...p, theme: legacy }));
            hasDevicePrefs = true;
          }
        } catch {
          /* ignore */
        }
      }
    }
    pullAccountPrefs(hasDevicePrefs);
  }, [pullAccountPrefs]);

  // Send the pending prefs now. On page hide/unload we use a keepalive fetch so
  // the request survives the page going away (sendBeacon can't issue a PUT).
  const flushSave = useCallback((onUnload = false) => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const body = pendingSave.current;
    if (!body || Object.keys(body).length === 0) return;
    pendingSave.current = null;
    if (onUnload && typeof fetch !== "undefined") {
      fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    } else {
      api.putSettings(body as unknown as Record<string, unknown>).catch(() => {});
    }
  }, []);

  /**
   * Queue the ACCOUNT half of a patch for the database.
   *
   * A PATCH, accumulated — not the whole preference object. Sending everything
   * meant every key went with an explicit value, so a write made before the
   * mailbox's own settings had loaded wrote `signature: ""` and `signatures: []`
   * straight over the real ones. Tapping a theme was enough to do it.
   */
  const persist = useCallback(
    (patch: Partial<Prefs>) => {
      const forAccount = accountScoped(patch);
      // A device-only change — a theme, the language — has no business touching
      // the mailbox at all.
      if (Object.keys(forAccount).length === 0) return;
      pendingSave.current = { ...(pendingSave.current ?? {}), ...forAccount };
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
      setPrefs((p) => ({ ...p, ...patch }));
      persist(patch);
      // Receivers sanitize + merge; only the originating tab persists to the DB.
      try {
        crossTab.current?.postMessage(patch);
      } catch {
        /* non-cloneable/closed channel — other tabs catch up on next load */
      }
    },
    [persist],
  );

  // The debug remote control, on a debuggable APK only. It is handed `update`
  // itself — the same function the Settings screen calls — so it can never put
  // the app in a state a user could not reach by tapping. See debug-api.ts.
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const router = useRouter();
  useEffect(
    () => installDebugApi(() => prefsRef.current, update, (path) => router.push(path)),
    [update, router],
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
