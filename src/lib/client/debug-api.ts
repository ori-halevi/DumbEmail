// A debug surface for driving the app on a real phone.
//
// WHY. The honest test for this app is the device, and everything that matters
// there is a preference: the language, the theme, the wallpaper, the sync
// cadence. Reaching them by hand means launching the app, opening the profile
// menu, scrolling settings and hunting a chip — per check, per rebuild. That
// cost is paid in attention, and it is what makes someone verify a change once
// instead of in both directions.
//
// So the page exposes what a human would otherwise tap, and
// `mobile/scripts/de.mjs` drives it over CDP from the PC. One command to put
// the app in a state, one to read back what it actually is.
//
// WHAT IT IS NOT: a back door. It changes only what the Settings screen already
// changes, through the SAME code path (`update` from PrefsProvider), so it
// cannot put the app in a state a user could not reach. There is no mail in it,
// no credentials, and nothing that writes to the mailbox.
//
// GATED ON A DEBUGGABLE BUILD, twice over. The attribute comes from the server,
// which gets it from `FLAG_DEBUGGABLE` (NodeRuntime), so a release APK never
// stamps it. And reaching this object at all needs CDP, which Capacitor only
// enables in a debug build. Neither gate is load-bearing on its own; together
// there is no release path that exposes it.
"use client";

import { sanitizePrefs, type Prefs } from "@/lib/prefs/prefs";

export interface DebugState {
  url: string;
  prefs: Prefs;
  /** The RESOLVED locale — what "system" actually came out as. */
  locale: string;
  dir: string;
  theme: string;
  /** What the Android shell has been told to paint its bars. */
  themeColor: string | null;
  shell: "native" | "web";
  /** Android's system font-size setting, as the page folded it in. */
  fontScale: string;
  /** What the page can see of the system bars. 0 everywhere means the WebView
   *  is inset by the shell rather than drawing under them. */
  safeArea: { top: string; right: string; bottom: string; left: string };
  activeAccount: string | null;
}

interface DebugApi {
  /** Everything worth knowing about the app's current state, in one object. */
  state(): DebugState;
  /** Change preferences exactly as the Settings screen does. */
  setPrefs(patch: Partial<Prefs>): Promise<DebugState>;
  /** Navigate inside the app (client-side, no reload). */
  go(path: string): void;
}

declare global {
  interface Window {
    __deDebug?: DebugApi;
  }
}

/**
 * A CSS custom property, or "unset".
 *
 * NOT "0px" when missing. The safe-area values come from the shell (Capacitor
 * injects them), so "0px" is a real and meaningful answer — the WebView is
 * inset by the shell and nothing is behind the system bars. Printing the same
 * "0px" for "nobody ever set this" would turn the absence of information into
 * a measurement, which is the one thing a debug tool must never do.
 */
function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "unset";
}

/**
 * Install the debug API, if this build is allowed one.
 *
 * Returns an uninstaller. Takes its two capabilities as arguments rather than
 * importing them: this module must not become a second way to change
 * preferences — it is a remote control for the one that already exists.
 */
export function installDebugApi(
  getPrefs: () => Prefs,
  setPrefs: (patch: Partial<Prefs>) => void,
  navigate: (path: string) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  if (document.documentElement.dataset.debuggable !== "1") return () => {};

  const state = (): DebugState => ({
    url: window.location.pathname + window.location.search,
    prefs: getPrefs(),
    locale: document.documentElement.lang,
    dir: document.documentElement.dir,
    theme: document.documentElement.dataset.theme ?? "",
    themeColor:
      document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
    shell: document.documentElement.dataset.shell === "native" ? "native" : "web",
    fontScale: cssVar("--de-font-scale"),
    safeArea: {
      top: cssVar("--safe-area-inset-top"),
      right: cssVar("--safe-area-inset-right"),
      bottom: cssVar("--safe-area-inset-bottom"),
      left: cssVar("--safe-area-inset-left"),
    },
    activeAccount: ((): string | null => {
      try {
        return localStorage.getItem("zeroStateActiveEmail");
      } catch {
        return null;
      }
    })(),
  });

  window.__deDebug = {
    state,
    setPrefs: (patch) => {
      // Through the SAME validation the stored preferences go through, so the
      // claim at the top of this file is actually true. `update` itself does
      // not sanitize — the Settings screen never needs it to, because a chip
      // can only offer a value that exists. A typed `de theme bogus` otherwise
      // left the page with no theme variables at all and wrote the nonsense to
      // the cookie.
      const clean = sanitizePrefs(patch);
      const dropped = Object.keys(patch).filter((k) => !(k in clean));
      if (dropped.length) {
        throw new Error(`rejected (not a valid preference or value): ${dropped.join(", ")}`);
      }
      setPrefs(clean);
      // React has to render, and the effects that reflect a preference onto
      // <html> (and push it to the shell) run after that. Reading back in the
      // same tick would report the state BEFORE the change — which is exactly
      // the kind of "it said it worked" that a debug tool must not produce.
      return new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(state()))),
      );
    },
    go: navigate,
  };

  return () => {
    delete window.__deDebug;
  };
}
