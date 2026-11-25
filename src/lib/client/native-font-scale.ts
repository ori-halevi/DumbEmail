// Make Android's system font-size setting scale the whole interface, not just
// the glyphs.
//
// WebView already reacts to that setting, but through `textZoom`, which
// multiplies FONT SIZES and nothing else. It does not change what a CSS `rem`
// is worth. This app sizes everything in rem on purpose — globals.css nudges the
// root to 118.75% precisely so "fonts, spacing, controls and avatars grow
// together in one proportion" — so textZoom breaks that proportion instead of
// honouring it. Measured on a Galaxy A54 at the system's 1.3: root font-size
// went 19px → 24.7px while the header's padding stayed at 9.5px. Text grew by a
// third inside boxes that did not, which is what truncates names and subjects
// in the chat list.
//
// Folding the scale into the root font-size instead uses the lever the design
// already has, so the layout keeps its proportions at every setting.
//
// The trade-off, stated plainly: Android's "font size" then behaves like its
// "display size" — a user who wanted only larger text also gets larger spacing
// and controls, and so still sees fewer rows at once. The alternative is text
// that outgrows its containers, which is what we measured.
//
// Flow, and why it is shaped this way:
//   page load  -> ask native for the scale (so a reload or a navigation cannot
//                 leave the page on a stale value; native never has to notice
//                 that the page changed)
//   reply      -> write it into a CSS variable
//   then       -> tell native to switch its own text zoom off
// That last step is deliberately last. Until the page has actually applied the
// scale, WebView's text-only zoom stays on, so a failure here degrades to "text
// scales but spacing does not" rather than to "the accessibility setting does
// nothing at all".

import { nativeOn, nativeSend, hasNativeChannel } from "./native-channel";

const VAR = "--de-font-scale";
const BASE_VAR = "--de-font-base";

declare global {
  interface Window {
    /** Called by native when the setting changes while the app is open. */
    __deFontScale?: (scale: number) => void;
  }
}

let installed = false;
let applied = false;

function apply(scale: number): void {
  if (!Number.isFinite(scale) || scale <= 0) return;
  // Drop the app's own +18.75% nudge here, so the system setting is the ONLY
  // multiplier. On the web that nudge is the only size control there is; on
  // Android the user already has one, and compounding them turned a chosen 1.3
  // into an effective 1.54 — enough to push the wordmark and the search
  // placeholder past the edge of a screen whose width does not scale.
  document.documentElement.style.setProperty(BASE_VAR, "100%");
  document.documentElement.style.setProperty(VAR, String(scale));
  if (applied) return;
  applied = true;
  // Only now is it safe to drop native's own text scaling.
  nativeSend("textZoomOff");
}

export function installNativeFontScale(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.__deFontScale = apply;

  if (!hasNativeChannel()) return;
  nativeOn((data) => {
    if (data.startsWith("fontScale:")) apply(parseFloat(data.slice("fontScale:".length)));
  });
  nativeSend("fontScale");
}
