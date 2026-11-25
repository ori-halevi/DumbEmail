// Is this server process the one running INSIDE the Android app?
//
// In the native build there is no remote server at all: `mobile/` ships a
// Capacitor shell whose JNI bridge starts this very Next server in-process on
// 127.0.0.1 (see mobile/android/.../NodeRuntime.java). So the server is the app,
// and `process.platform` is a direct, honest answer rather than a sniff.
//
// This matters because the WebView navigates OFF the Capacitor origin onto the
// server's own origin, which means Capacitor's injected bridge and all of its
// plugins are unavailable on the app's pages. The server is therefore the only
// place that reliably knows, and it passes the fact to the client through the
// `data-shell` attribute on <html> (set in app/layout.tsx, read by
// `isNativeShell()` in lib/client/pwa.ts).
//
// Use it for things that are nonsense inside an installed app — offering to
// "add to home screen", say — never to gate a capability. Capabilities should
// be detected, because the same build also runs in an ordinary browser.

/** True when this process is the in-app runtime of the Android build. */
export function isNativeShell(): boolean {
  return process.platform === "android";
}
