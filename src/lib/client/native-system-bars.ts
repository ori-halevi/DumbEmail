// Make Android's status and navigation bars belong to the app's theme.
//
// WHAT WAS WRONG. The strips behind those bars are the decor view's background,
// and it is set once from the Android theme — `@color/brand`. So they stayed
// DumbEmail blue no matter which of the eight themes the user picked: a blue
// band above a cream-coloured Cupcake app, with white icons that a light theme
// barely shows. The in-app `<meta name="theme-color">` does not help here;
// inside a WebView that tag colours nothing, because there is no browser chrome
// to colour.
//
// WHY NOT CSS. The page cannot reach those strips at all. Capacitor insets the
// WebView by the system bars (see its SystemBars plugin), which is why nothing
// in this app is ever hidden behind them — and also why the page's own
// background stops short of them. Painting them is native's job; the page's job
// is to say what colour.
//
// ON THE WEB this does nothing: there is no shell to tell.
"use client";

import { nativeSend } from "./native-channel";

/**
 * Tell the shell what colour the system bars should be.
 *
 * Takes the theme's own `themeColor` — the same value the web build puts in
 * `<meta name="theme-color">` — so the bars can never drift from the chrome
 * they sit against. Native decides the ICON colour from it, rather than being
 * told twice: one colour has exactly one readable answer, and deriving it there
 * keeps the two from disagreeing.
 */
export function syncSystemBars(themeColor: string): void {
  if (!/^#[0-9a-f]{6}$/i.test(themeColor)) return;
  nativeSend(`bars:${themeColor}`);
}
