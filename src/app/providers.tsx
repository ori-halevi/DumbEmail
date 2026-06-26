"use client";

import { PrefsProvider } from "@/components/prefs/PrefsProvider";
import { ServiceWorkerRegister } from "@/components/util/ServiceWorkerRegister";
import { ActiveAccountWatcher } from "@/components/util/ActiveAccountWatcher";
import type { Locale, Prefs } from "@/lib/prefs/prefs";

// Client-side app shell: preferences/i18n context + PWA service-worker registration.
export function Providers({
  initialPrefs,
  initialLocale,
  children,
}: {
  initialPrefs: Prefs;
  initialLocale: Locale;
  children: React.ReactNode;
}) {
  return (
    <PrefsProvider initialPrefs={initialPrefs} initialLocale={initialLocale}>
      {children}
      <ServiceWorkerRegister />
      <ActiveAccountWatcher />
    </PrefsProvider>
  );
}
