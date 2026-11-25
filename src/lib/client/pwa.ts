// PWA install plumbing — everything the "add to home screen" offer needs, kept
// out of the React tree so the `beforeinstallprompt` event (which can fire before
// any component mounts) is captured the moment this module is first imported.
//
// The one-tap install only exists on Chromium/Android via `beforeinstallprompt`.
// iOS Safari has no such API — there we can only *show instructions* (Share →
// Add to Home Screen). So callers branch on platform + whether a prompt is armed.

// The non-standard event Chromium fires; typed locally since lib.dom lacks it.
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const subscribers = new Set<() => void>();
const notify = () => subscribers.forEach((cb) => cb());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    // Stop Chrome's own mini-infobar so we control when/where the offer appears.
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notify();
  });
  // Fired once the app is actually installed (via our prompt or the browser menu).
  // Drop the stale event and remember it, so we never nag an installed user again.
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    try {
      localStorage.setItem(INSTALL_CHOICE_KEY, "installed");
    } catch {
      /* storage blocked — worst case we offer once more; harmless */
    }
    notify();
  });
}

/** Subscribe to prompt-availability changes (for React's useSyncExternalStore). */
export function subscribeInstall(cb: () => void): () => void {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

/** True once a one-tap install prompt is armed (Chromium/Android only). */
export function canPromptInstall(): boolean {
  return deferredPrompt !== null;
}

/** Fire the native install prompt. Returns the user's choice, or "unavailable"
 *  when no prompt is armed (iOS, or Chrome hasn't offered one yet). */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const evt = deferredPrompt;
  if (!evt) return "unavailable";
  await evt.prompt();
  const { outcome } = await evt.userChoice;
  deferredPrompt = null; // a prompt is single-use
  notify();
  return outcome;
}

export type Platform = "ios" | "android" | "other";

/** Coarse platform sniff — only to pick the install *instructions*, never to gate
 *  features. iPadOS 13+ masquerades as MacIntel, so touch-count disambiguates. */
export function getPlatform(): Platform {
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) return "ios";
  if (/android/i.test(ua)) return "android";
  return "other";
}

/** Already running as an installed app (standalone window) — never offer install. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    // iOS Safari's non-standard flag for home-screen apps.
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** A phone/tablet browser — where an install actually improves things. Desktop
 *  and already-installed windows are excluded by the caller. */
export function isMobileBrowser(): boolean {
  if (typeof window === "undefined") return false;
  if (getPlatform() !== "other") return true;
  // Fallback for Android skins with an odd UA: a coarse pointer on a narrow screen.
  return window.matchMedia?.("(pointer: coarse)").matches === true && window.innerWidth < 900;
}

const INSTALL_CHOICE_KEY = "de_install_choice";

/** The user said "continue in the browser" (or already installed) — respect it
 *  and stop offering, across sessions. */
export function installOfferDismissed(): boolean {
  try {
    return !!localStorage.getItem(INSTALL_CHOICE_KEY);
  } catch {
    return false;
  }
}

/** Persist a permanent "don't offer again" choice. */
export function dismissInstallOffer(): void {
  try {
    localStorage.setItem(INSTALL_CHOICE_KEY, "dismissed");
  } catch {
    /* storage blocked — the offer may reappear next session; acceptable */
  }
}

/** Running inside our own Android app rather than a browser.
 *
 *  `isStandalone()` does not catch this: a Capacitor WebView reports
 *  `display-mode: browser`, so every install check would pass and the app would
 *  offer to add itself to the home screen while already being on it.
 *
 *  The flag is stamped on <html> by the server, because the WebView loads the
 *  app from the in-app server's origin where Capacitor injects nothing — see
 *  [@/lib/native]. Absent (a real browser) it is simply false. */
export function isNativeShell(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.shell === "native";
}

/** The standing eligibility gate: a mobile browser, not already installed, and
 *  not previously dismissed. Availability of a one-tap prompt is separate. */
export function shouldOfferInstall(): boolean {
  return (
    !isNativeShell() && isMobileBrowser() && !isStandalone() && !installOfferDismissed()
  );
}
