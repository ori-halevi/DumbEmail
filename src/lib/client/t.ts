"use client";

// Translating from outside React.
//
// Most UI text goes through `useT()`, but the stores do not have a component to
// hang a hook on — toast.ts and relay.ts push user-visible text from plain
// modules. Those strings were therefore written in Hebrew, inline, which made
// them silently WRONG for anyone using the app in English: a toast in Hebrew
// over an English screen.
//
// `<html lang>` is the one place the current locale is readable without a hook:
// PrefsProvider sets it (and `dir`) on every locale change, so it is always
// current and needs no store of its own.
import { makeT, type TFunction } from "@/lib/i18n";

/** A translator bound to the locale the page is currently showing. Call it at
 *  the moment the text is needed — never cache it, or a language change would
 *  leave stale strings behind. */
export function clientT(): TFunction {
  const lang = typeof document === "undefined" ? "he" : document.documentElement.lang;
  return makeT(lang === "en" ? "en" : "he");
}
