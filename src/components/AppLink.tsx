"use client";

import { useEffect, useState } from "react";
import { Link2, Check, Copy } from "lucide-react";
import { usePrefs } from "@/components/prefs/PrefsProvider";

// A subtle, copyable display of the app's OWN url — read live from the browser
// (location.origin), so it always reflects the current domain even after a
// domain change, with nothing hardcoded. Handy because an installed PWA hides
// the address bar. Strings are inline (just two) to stay out of the dictionary;
// move them to en/he later if desired.
export function AppLink() {
  const { locale } = usePrefs();
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => setOrigin(window.location.origin), []);
  if (!origin) return null;

  const label = locale === "he" ? "כתובת האפליקציה" : "App link";
  const copiedLabel = locale === "he" ? "הועתק" : "Copied";

  async function copy() {
    try {
      await navigator.clipboard.writeText(origin);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — the url is still visible to select manually */
    }
  }

  return (
    <button
      onClick={copy}
      title={label}
      className="mt-3 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start active:bg-black/5"
      style={{ border: "1px solid var(--border)" }}
    >
      <Link2 className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
      <span className="min-w-0 flex-1">
        <span className="block text-[0.6875rem]" style={{ color: "var(--muted)" }}>
          {label}
        </span>
        <span className="block truncate text-[0.8125rem]" dir="ltr">
          {origin}
        </span>
      </span>
      {copied ? (
        <span
          className="flex shrink-0 items-center gap-1 text-[0.75rem]"
          style={{ color: "var(--accent)" }}
        >
          <Check className="h-4 w-4" />
          {copiedLabel}
        </span>
      ) : (
        <Copy className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
      )}
    </button>
  );
}
