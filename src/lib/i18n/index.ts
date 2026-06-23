// Tiny i18n runtime: a locale → dictionary map + an interpolating translate().
import type { Locale } from "@/lib/prefs/prefs";
import { en, type MessageKey, type Messages } from "./dictionaries/en";
import { he } from "./dictionaries/he";

export type { MessageKey, Messages };

const DICTS: Record<Locale, Messages> = { en, he };

export type TVars = Record<string, string | number>;

/** Translate a key for a locale, replacing {name} placeholders from vars. */
export function translate(locale: Locale, key: MessageKey, vars?: TVars): string {
  const template = DICTS[locale][key] ?? en[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in vars ? String(vars[name]) : `{${name}}`,
  );
}

/** A bound translator for one locale (what components receive via useT). */
export type TFunction = (key: MessageKey, vars?: TVars) => string;

export function makeT(locale: Locale): TFunction {
  return (key, vars) => translate(locale, key, vars);
}
