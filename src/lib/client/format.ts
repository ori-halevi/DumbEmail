// Locale-aware date/time formatting for the chat UI. The active locale is set
// once by the prefs provider (setFormatLocale) so call sites stay arg-free;
// components re-render on a language switch (they consume the i18n context).
import type { Locale } from "@/lib/prefs/prefs";

let currentLocale: Locale = "he";
export function setFormatLocale(locale: Locale): void {
  currentLocale = locale;
}

const INTL_LOCALE: Record<Locale, string> = { he: "he-IL", en: "en-US" };
const WORD: Record<Locale, { today: string; yesterday: string }> = {
  he: { today: "היום", yesterday: "אתמול" },
  en: { today: "Today", yesterday: "Yesterday" },
};

function intl(opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(INTL_LOCALE[currentLocale], opts);
}

/** The active BCP-47 locale, for ad-hoc Intl calls (e.g. a calendar event date). */
export function intlLocale(): string {
  return INTL_LOCALE[currentLocale];
}

/** A locale-grouped integer — admin counts etc., so separators follow the chosen
 *  UI language rather than the browser's. */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat(INTL_LOCALE[currentLocale]).format(n);
}

/** A human-readable byte size (B/KB/MB/GB/TB), one decimal under 10 of a unit. */
export function formatBytes(n: number): string {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** A short, locale-aware "DD/MM/YY, HH:MM" stamp for admin/settings rows. The
 *  caller passes the active `locale` (these screens read it from the prefs ctx
 *  rather than the module-level format locale). */
export function formatDateTime(ms: number, locale: Locale): string {
  return new Date(ms).toLocaleString(INTL_LOCALE[locale], {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Time only — for message bubbles. */
export function formatTime(ms: number): string {
  return intl({ hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
}

/** Compact stamp for list rows: time today, "yesterday", weekday this week, else date. */
export function formatListStamp(ms: number | null): string {
  if (!ms) return "";
  const now = new Date();
  const d = new Date(ms);
  const today = startOfDay(now);
  const that = startOfDay(d);
  const dayMs = 86_400_000;
  if (that === today) return intl({ hour: "2-digit", minute: "2-digit" }).format(d);
  if (that === today - dayMs) return WORD[currentLocale].yesterday;
  if (today - that < 7 * dayMs) return intl({ weekday: "long" }).format(d);
  return intl({ day: "2-digit", month: "2-digit", year: "2-digit" }).format(d);
}

/** Full day separator used between message groups. */
export function formatDaySeparator(ms: number): string {
  const now = new Date();
  const today = startOfDay(now);
  const that = startOfDay(new Date(ms));
  const dayMs = 86_400_000;
  if (that === today) return WORD[currentLocale].today;
  if (that === today - dayMs) return WORD[currentLocale].yesterday;
  return intl({ weekday: "long", day: "numeric", month: "long" }).format(new Date(ms));
}

export function sameDay(a: number, b: number): boolean {
  return startOfDay(new Date(a)) === startOfDay(new Date(b));
}
