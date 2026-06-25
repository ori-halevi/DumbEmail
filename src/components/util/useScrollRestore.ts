"use client";

import { useEffect, useRef, type RefObject } from "react";

// Preserve a scroll container's position across navigations. Next's App Router
// only restores the *window* scroll, not inner `overflow-y-auto` panels — so a
// list (topics, chats) jumps back to the top when the user returns via Back.
//
// Attach the returned ref to the scroll element. Position is persisted per `key`
// in sessionStorage (survives Back/forward within the tab, cleared on close) and
// restored once `ready` flips true — i.e. after the list content has rendered,
// so there's actually something to scroll.
export function useScrollRestore<T extends HTMLElement = HTMLDivElement>(
  key: string,
  ready: boolean,
): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const restored = useRef(false);

  // Persist on scroll (coalesced to one write per frame).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(key, String(el.scrollTop));
        } catch {
          /* storage unavailable — position just won't persist */
        }
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
    };
  }, [key]);

  // Restore once — as soon as the content is ready.
  useEffect(() => {
    if (!ready || restored.current) return;
    const el = ref.current;
    if (!el) return;
    try {
      const saved = sessionStorage.getItem(key);
      if (saved != null) el.scrollTop = Number(saved) || 0;
    } catch {
      /* ignore */
    }
    restored.current = true;
  }, [key, ready]);

  return ref;
}
