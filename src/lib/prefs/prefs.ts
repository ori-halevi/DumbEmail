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

export interface Prefs {
  lang: LangPref;
  theme: ThemeKey;
}

export const DEFAULT_PREFS: Prefs = { lang: "system", theme: DEFAULT_THEME };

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
