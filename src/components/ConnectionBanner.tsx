"use client";

import { WifiOff } from "lucide-react";
import { useOnline } from "@/lib/client/connection";
import { useT } from "@/components/prefs/PrefsProvider";

// A slim red bar shown — in normal flow, right under the app header — whenever the
// connection drops. It tells the user the app is running from saved data rather
// than throwing them to a dead "no internet" screen. Renders nothing while online.
export function ConnectionBanner() {
  const online = useOnline();
  const t = useT();
  if (online) return null;
  return (
    <div
      className="flex items-center justify-center gap-2 px-3 py-1.5 text-[0.75rem] font-medium text-white"
      style={{ background: "#dc2626" }}
      role="status"
      aria-live="polite"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{t("conn.offline")}</span>
    </div>
  );
}
