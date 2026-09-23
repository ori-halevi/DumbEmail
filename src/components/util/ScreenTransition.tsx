"use client";

import { useLayoutEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { DESKTOP_MIN_WIDTH } from "@/components/util/useIsDesktop";

// Screen-to-screen motion for the whole app: when the route changes, the new
// screen eases in instead of snapping — from the inline END when you go deeper (a
// pushed screen, like the platform navigation stacks: from the left in Hebrew),
// and a shorter, softer settle from the other side when you come back.
//
// Direction comes from HOW we got here, not from comparing URLs: a Back is always
// a history pop (we only push going down — see useBackClose), so a popstate just
// before the route change means "back". Overlay sentinels pop history too, but
// they don't change the pathname, so they never reach this effect; the flag is
// time-bounded so a stale one can't mislabel the next forward push.
//
// The animation is imperative (Web Animations, no fill) on one persistent wrapper,
// so nothing remounts and nothing stays transformed afterwards — a leftover
// transform would trap every position:fixed overlay inside the screen.

let lastPopAt = 0;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    lastPopAt = Date.now();
  });
}
// A route change this soon after a popstate is that pop landing.
const POP_WINDOW_MS = 1500;

export function ScreenTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const ref = useRef<HTMLDivElement>(null);
  const prevPath = useRef(pathname);

  useLayoutEffect(() => {
    const from = prevPath.current;
    prevPath.current = pathname;
    const el = ref.current;
    if (!el || from === pathname || typeof el.animate !== "function") return;

    const back = Date.now() - lastPopAt < POP_WINDOW_MS;
    lastPopAt = 0;

    // The desktop chat shell keeps its panes on screen across these routes (only
    // the pane whose content changed settles in — see ChatsShell); sliding the
    // whole shell would throw the rail and lists around on every click.
    const inShell = (p: string | null) => !!p && (p === "/chats" || p.startsWith("/chats/"));
    if (window.innerWidth >= DESKTOP_MIN_WIDTH && inShell(from) && inShell(pathname)) return;

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const rtl = document.documentElement.dir === "rtl";
    // Forward: in from the inline end. Back: a shorter drift from the inline start.
    const dx = reduce ? 0 : (back ? -14 : 28) * (rtl ? -1 : 1);
    el.animate(
      [
        { opacity: 0, transform: `translateX(${dx}px)` },
        { opacity: 1, transform: "translateX(0)" },
      ],
      { duration: back ? 200 : 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [pathname]);

  // height:100% keeps the html → body → screen height chain intact for screens
  // that size with h-full; svh-sized screens don't care either way.
  return (
    <div ref={ref} style={{ height: "100%" }}>
      {children}
    </div>
  );
}
