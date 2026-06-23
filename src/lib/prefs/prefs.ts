// Shared shapes + helpers for user preferences (language + theme). Pure, usable
// on both server (cookie/Accept-Language) and client (navigator).
import { DEFAULT_THEME, isThemeKey, type ThemeKey } from "@/lib/themes";

export type Locale = "en" | "he";
export type LangPref = Locale | "system";

export const LOCALES: Locale[] = ["en", "he"];
/** The app's mother tongue — used when detection finds neither he nor en. */
export const DEFAULT_LOCALE: Locale = "he";
export const PREFS_COOKIE = "de_prefs";
/** Legacy localStorage key from the pre-i18n theme-only era (migrated on load). */
export const LEGACY_THEME_KEY = "theme";

/** Allowed background-sync intervals (seconds) offered in Settings. */
export const SYNC_INTERVALS = [30, 60, 180, 300] as const;
export type SyncInterval = (typeof SYNC_INTERVALS)[number];

export interface Prefs {
  lang: LangPref;
  theme: ThemeKey;
  /** Pull new mail automatically while the app is open. */
  autoSync: boolean;
  /** How often the open list/chat polls for new mail (seconds). */
  syncIntervalSec: SyncInterval;
  /** Enter sends the message (off → Enter is a newline, button sends). */
  enterToSend: boolean;
  /** Personal signature appended to the body of new conversations you start. */
  signature: string;
}

export const DEFAULT_PREFS: Prefs = {
  lang: "system",
  theme: DEFAULT_THEME,
  autoSync: true,
  syncIntervalSec: 60,
  enterToSend: true,
  signature: "",
};

function isSyncInterval(v: unknown): v is SyncInterval {
  return typeof v === "number" && (SYNC_INTERVALS as readonly number[]).includes(v);
}

export function isLocale(v: unknown): v is Locale {
  return v === "en" || v === "he";
}
export function isLangPref(v: unknown): v is LangPref {
  return v === "system" || isLocale(v);
}
export function dirFor(locale: Locale): "rtl" | "ltr" {
  return locale === "he" ? "rtl" : "ltr";
}

/** Resolve a stored pref into a concrete locale using a pre-computed detection. */
export function resolveLocale(pref: LangPref, detected: Locale): Locale {
  return pref === "system" ? detected : pref;
}

function pickLocale(tags: string[]): Locale {
  for (const raw of tags) {
    const tag = (raw || "").toLowerCase().trim();
    if (tag.startsWith("he") || tag.startsWith("iw")) return "he";
    if (tag.startsWith("en")) return "en";
  }
  return DEFAULT_LOCALE;
}

/** Client-only: best-effort locale from the browser's language list. */
export function detectClientLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const langs = navigator.languages?.length ? [...navigator.languages] : [navigator.language];
  return pickLocale(langs);
}

/** Server-only: locale from an Accept-Language header (ignores q-weights, takes order). */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  return pickLocale(header.split(",").map((p) => p.split(";")[0]));
}

export function sanitizePrefs(raw: unknown): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (isLangPref(r.lang)) out.lang = r.lang;
    if (isThemeKey(r.theme)) out.theme = r.theme;
    if (typeof r.autoSync === "boolean") out.autoSync = r.autoSync;
    if (isSyncInterval(r.syncIntervalSec)) out.syncIntervalSec = r.syncIntervalSec;
    if (typeof r.enterToSend === "boolean") out.enterToSend = r.enterToSend;
    // Cap a stored signature so a runaway value can't bloat the cookie/DB row.
    if (typeof r.signature === "string") out.signature = r.signature.slice(0, 2000);
  }
  return out;
}

/** Parse the prefs cookie value (JSON) into a sanitized partial. */
export function parsePrefsCookie(value: string | undefined | null): Partial<Prefs> {
  if (!value) return {};
  try {
    return sanitizePrefs(JSON.parse(value));
  } catch {
    return {};
  }
}
