"use client";

import { useCallback, useEffect, useState } from "react";

// Persisted, user-controlled geometry for the desktop multi-pane shell. The two
// nav columns (contacts + topics) can be dragged to any width and the contacts
// column can be collapsed to the icon rail — all remembered across reloads so the
// desktop layout is the user's, not a fixed compromise. Mobile never reads this.

const KEY = "de_desktop_layout_v1";

export type DesktopLayout = {
  /** false → the leading column is the 76px icon rail; true → the full list. */
  navExpanded: boolean;
  /** Width of the full contacts list column, in px. */
  contactsW: number;
  /** Width of the topics column, in px. */
  topicsW: number;
  /** true → hide the middle topics column while a thread is open (chat fills). */
  topicsCollapsed: boolean;
};

export const LAYOUT_DEFAULTS: DesktopLayout = {
  navExpanded: true,
  contactsW: 340,
  topicsW: 360,
  topicsCollapsed: false,
};

// Drag bounds. The maxima stay modest so a resize can never starve the
// conversation pane on a typical laptop screen.
export const LAYOUT_BOUNDS = {
  contacts: { min: 280, max: 520 },
  topics: { min: 280, max: 520 },
} as const;

export function useDesktopLayout() {
  // Seed with the defaults so the very first client render matches the server's
  // markup (no hydration mismatch); a customised layout lands one frame later
  // from localStorage, which only the user who changed it will ever notice.
  const [layout, setLayout] = useState<DesktopLayout>(LAYOUT_DEFAULTS);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<DesktopLayout>;
        setLayout((prev) => ({ ...prev, ...saved }));
      }
    } catch {
      /* storage unavailable / corrupt — keep the defaults */
    }
  }, []);

  const update = useCallback((patch: Partial<DesktopLayout>) => {
    setLayout((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — the change still applies for this session */
      }
      return next;
    });
  }, []);

  return { layout, update };
}
