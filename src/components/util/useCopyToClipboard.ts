"use client";

import { useState } from "react";

// Shared "copy text, briefly show a ✓/copied state, then reset" behavior used by
// small copy chips around the app. Keeps the exact prior semantics: write to the
// clipboard, flip `copied` true, and clear it after COPIED_RESET_MS. Failures are
// swallowed (the source text stays selectable as a manual fallback).
export const COPIED_RESET_MS = 1500;

export function useCopyToClipboard(): {
  copied: boolean;
  copy: (text: string) => Promise<void>;
} {
  const [copied, setCopied] = useState(false);

  async function copy(text: string) {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      /* clipboard blocked — the text is still selectable to copy manually */
    }
  }

  return { copied, copy };
}
