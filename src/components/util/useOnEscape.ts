import { useEffect } from "react";

// Close-on-Escape for overlays/sheets. Mounted only while the overlay is open,
// so the listener lives exactly as long as the thing it dismisses.
export function useOnEscape(onEscape: () => void) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onEscape();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onEscape]);
}
