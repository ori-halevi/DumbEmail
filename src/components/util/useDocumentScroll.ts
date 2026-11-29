"use client";

import { useEffect, useState } from "react";
import { isNativeShell } from "@/lib/client/shell";

/**
 * Let the DOCUMENT scroll this screen, in the Android app only.
 *
 * <p>WHY. The phone's long screenshot ("צילום גלילה") is the reason, and it is
 * the only reason. Both engines that can take one measure a WebView the same
 * way — how far its DOCUMENT is scrolled — and this app's shell is a fixed
 * viewport whose lists scroll inside an overflow div, so both of them read zero
 * forever and the phone says the feature is not available here. Samsung's own
 * log names it outright: `Ignore detectedAreaWebView as scrollY is zero`. A
 * custom ScrollCaptureCallback was built first and answered correctly; One UI
 * still preferred its own engine, failed, and told the user it had failed. The
 * shape the phone can photograph is a page that really scrolls.
 *
 * <p>WHAT IT COSTS. While this is on, the screen is as tall as its content and
 * the bars float over it (see `html.de-doc` in globals.css), so anything that
 * reads or moves the scroll has to ask the PAGE rather than the div. The web
 * app keeps the fixed three-pane shell untouched: a browser has no screenshot
 * bar to serve, and the desktop layout is built on that shell.
 *
 * @param active false while the screen does not want it (a sheet, a sub-screen)
 * @returns whether the page is the scroller right now
 */
export function useDocumentScroll(active = true): boolean {
  // Decided on the FIRST render, not in the effect that follows it. A screen
  // scrolls itself to the newest message as it opens, and a mode that arrives
  // one render late sends that scroll to the box nobody is scrolling any more —
  // the chat then opens at its oldest message, which is the wrong end of a
  // conversation. Nothing in the markup depends on it, so the server's "false"
  // and the app's "true" produce the same HTML.
  const [on] = useState(() => active && isNativeShell());

  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    root.classList.add("de-doc");
    // The header floats over the page, so the content needs to start below it —
    // and its height is not a constant (a banner, two lines of title, the system
    // font scale). Measured live, published as a variable the CSS reads.
    // The bars that must stay on screen: the header, plus anything the screen
    // marked (a search field, a row of tabs). They are fixed by the stylesheet
    // and STACKED here, each one under the last — CSS cannot add up the heights
    // of its own siblings, and these heights are not constants (a long title,
    // the system font scale, a banner that comes and goes).
    const bars = [
      ...document.querySelectorAll<HTMLElement>(".app-screen > header, .app-screen [data-doc-bar]"),
    ];
    const measure = () => {
      let top = 0;
      for (const bar of bars) {
        bar.style.top = `${top}px`;
        top += bar.offsetHeight;
      }
      // Where the content may start: below all of them.
      root.style.setProperty("--de-doc-head", `${top}px`);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    for (const bar of bars) ro?.observe(bar);
    return () => {
      ro?.disconnect();
      root.classList.remove("de-doc");
      root.style.removeProperty("--de-doc-head");
      for (const bar of bars) bar.style.removeProperty("top");
      // Leaving the mode leaves the PAGE scrolled wherever the chat was. The
      // screen underneath scrolls inside itself again and would open halfway
      // down with no way to tell why.
      window.scrollTo(0, 0);
    };
  }, [on]);

  return on;
}
