// Locale primitives shared by the i18n layer, the prefs store, the cookie bridge
// and the server layout. Dependency-free so it imports from both client & server.
//
// DumbEmail ships Hebrew-first (the app was authored in Hebrew), so `he` is the
// default and the canonical message source; `en` is the translation overlay.

export type Locale = "he" | "en";

/** What the user can choose. (No "system" yet — kept simple; easy to add later.) */
export type LocalePref = Locale;

export const LOCALES: readonly Locale[] = ["he", "en"] as const;

/** Default + final fallback. Hebrew, to match the app's authored language. */
export const DEFAULT_LOCALE: Locale = "he";

/** Locales written right-to-left. */
const RTL_LOCALES: readonly Locale[] = ["he"] as const;

/** Cookie mirroring the active locale so the server can render the correct
 *  <html lang/dir> with no hydration flash. Read in app/layout.tsx. */
export const LOCALE_COOKIE = "de_locale";

/** Display metadata for the language switcher. `native` is shown in the menu. */
export const LOCALE_META: Record<Locale, { native: string; english: string; flag: string }> = {
  he: { native: "עברית", english: "Hebrew", flag: "🇮🇱" },
  en: { native: "English", english: "English", flag: "🇬🇧" },
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function isRtl(locale: Locale): boolean {
  return RTL_LOCALES.includes(locale);
}

export function dirFor(locale: Locale): "rtl" | "ltr" {
  return isRtl(locale) ? "rtl" : "ltr";
}

/**
 * Pick the best supported locale from an ordered list of BCP-47 candidates
 * (e.g. `navigator.languages`). Matches on the primary subtag so "he-IL" → "he".
 */
export function matchLocale(candidates: readonly string[] | undefined): Locale {
  for (const tag of candidates ?? []) {
    const primary = tag.toLowerCase().split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return DEFAULT_LOCALE;
}
