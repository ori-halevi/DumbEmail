"use client";

import { PrefsProvider } from "@/components/prefs/PrefsProvider";
import { ServiceWorkerRegister } from "@/components/util/ServiceWorkerRegister";
import { ActiveAccountWatcher } from "@/components/util/ActiveAccountWatcher";
import { ScreenTransition } from "@/components/util/ScreenTransition";
import { InAppLinks } from "@/components/util/InAppLinks";
import type { Locale, Prefs } from "@/lib/prefs/prefs";

// Client-side app shell: preferences/i18n context, route-change motion, in-app
// routing of links to ourselves, and PWA service-worker registration.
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
      <ScreenTransition>{children}</ScreenTransition>
      <ServiceWorkerRegister />
      <ActiveAccountWatcher />
      <InAppLinks />
    </PrefsProvider>
  );
}
