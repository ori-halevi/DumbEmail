"use client";

import { useEffect } from "react";
import { watchActiveAccount } from "@/lib/client/active-account";

// Cross-tab convergence for the multi-account active mailbox. When another tab
// switches/adds/removes the active account (which rewrites the SHARED session
// cookie + the shared active-email key together), this tab is silently re-pointed
// at that account's data while still painting the previous one's rows. Reloading
// re-anchors every screen to the now-active mailbox. Mounts once at the app shell;
// renders nothing.
export function ActiveAccountWatcher() {
  useEffect(
    () =>
      watchActiveAccount(() => {
        window.location.reload();
      }),
    [],
  );
  return null;
}
