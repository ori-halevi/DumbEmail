// Which shell is the app running in — our Android app, or an ordinary browser?
//
// The flag is stamped on <html> by the server (see [@/lib/native]), because the
// WebView loads the app from the in-app server's own origin where Capacitor
// injects nothing: `window.Capacitor` is genuinely undefined there, verified on
// a device. The server, which IS the app in that build, is the only thing that
// knows for certain.
//
// Its own module so the back-button code can ask without importing
// [./pwa], whose module body installs a `beforeinstallprompt` listener.
//
// Use it only for things that are different in kind inside an installed app —
// an "add to home screen" offer, a real hardware Back button. Never to gate a
// capability: the same build also runs in a browser, so capabilities get
// detected.

/** True when running inside the native Android shell. */
export function isNativeShell(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.shell === "native";
}
