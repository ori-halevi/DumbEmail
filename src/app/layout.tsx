import type { Metadata, Viewport } from "next";
import { Heebo } from "next/font/google";
import { cookies, headers } from "next/headers";
import "./globals.css";
import { Providers } from "./providers";
import {
  DEFAULT_PREFS,
  PREFS_COOKIE,
  dirFor,
  localeFromAcceptLanguage,
  parsePrefsCookie,
  resolveLocale,
  type Prefs,
} from "@/lib/prefs/prefs";
import { THEMES } from "@/lib/themes";
import { isNativeShell, isDebuggableBuild } from "@/lib/native";

// Runs before first paint: apply the saved theme + language so non-default users
// don't see a flash of the default before React hydrates. Handles the legacy
// localStorage theme (pre-cookie) and resolves "system" language via navigator.
const bootScript = `(function(){try{
var d=document.documentElement;
var m=document.cookie.match(/(?:^|; )${PREFS_COOKIE}=([^;]*)/);
var p=m?JSON.parse(decodeURIComponent(m[1])):null;
var t=p&&p.theme; if(!t){var lt=localStorage.getItem('theme'); if(lt)t=lt;}
if(t)d.dataset.theme=t;
var w=p&&p.chatWallpaper; if(w)d.dataset.wallpaper=w;
var l=p&&p.lang;
if(!l||l==='system'){var n=(navigator.language||'').toLowerCase();l=(n.indexOf('he')===0||n.indexOf('iw')===0)?'he':(n.indexOf('en')===0?'en':(d.lang||'he'));}
if(l){d.lang=l;d.dir=(l==='he')?'rtl':'ltr';}
// Stamp the viewport width (de_vw) so the next render of /chats can SSR the
// right layout (mobile single-screen vs desktop multi-pane) with no flash.
// Keep 1024 in lockstep with DESKTOP_MIN_WIDTH in components/util/useIsDesktop.ts.
var vw=(window.innerWidth>=1024)?'d':'m';d.dataset.vw=vw;
document.cookie='de_vw='+vw+';path=/;max-age=31536000;SameSite=Lax';
// Mark the Android build. Stamped here because the WebView loads the app from
// the in-app server's own origin, where Capacitor's bridge is NOT injected —
// the server (which IS the app) is the only reliable source. See lib/native.ts.
${isNativeShell() ? "d.dataset.shell='native';" : ""}
// A debuggable APK only. Gates the debug API — see lib/client/debug-api.ts.
${isDebuggableBuild() ? "d.dataset.debuggable='1';" : ""}
}catch(e){}})();`;

const heebo = Heebo({
  subsets: ["hebrew", "latin"],
  variable: "--font-app",
  display: "swap",
  // Don't force-preload every subset. Next preloads one <link rel=preload> per
  // subset, but this app is Hebrew-first, so the not-yet-rendered slice trips
  // Chrome's "preloaded but not used within a few seconds" warning. With
  // display:swap the slices still load on demand via @font-face (fallback shown
  // first, no FOIT), so dropping the preload only removes the noise.
  preload: false,
});

export const metadata: Metadata = {
  title: "DumbEmail",
  description: "המייל שלך כמו צ'אט — שיחות לפי איש קשר.",
  applicationName: "DumbEmail",
  appleWebApp: { capable: true, title: "DumbEmail", statusBarStyle: "default" },
  icons: { icon: "/icon.svg?v=2", apple: "/icons/apple-touch-icon.png?v=2" },
};

// Resolve the mobile browser-chrome colour from the saved theme on the SERVER, so
// the status bar is correct on first paint AND stays correct across client-side
// navigations — App Router re-applies this viewport's theme-color on every
// navigation, so a static value would snap the chrome back to light each time.
// (PrefsProvider still updates it live when the theme is switched in-app.)
export async function generateViewport(): Promise<Viewport> {
  const cookieStore = await cookies();
  const prefs: Prefs = {
    ...DEFAULT_PREFS,
    ...parsePrefsCookie(cookieStore.get(PREFS_COOKIE)?.value),
  };
  const themeColor = THEMES.find((t) => t.key === prefs.theme)?.themeColor ?? "#f0f2f5";
  return {
    width: "device-width",
    initialScale: 1,
    // Allow zoom — disabling it is an accessibility barrier for low-vision users.
    maximumScale: 5,
    userScalable: true,
    themeColor,
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Resolve the initial language + theme on the server so the first paint is
  // already correct (no flash) for returning users.
  const cookieStore = await cookies();
  const initialPrefs: Prefs = {
    ...DEFAULT_PREFS,
    ...parsePrefsCookie(cookieStore.get(PREFS_COOKIE)?.value),
  };
  const hdrs = await headers();
  const accept = hdrs.get("accept-language");
  const initialLocale = resolveLocale(initialPrefs.lang, localeFromAcceptLanguage(accept));
  // CSP nonce minted per-request by middleware. The boot script is inline, so under
  // the nonce-based policy it only runs if it carries this exact nonce. (Next stamps
  // its own scripts automatically from the same request-side CSP header.)
  const nonce = hdrs.get("x-nonce") ?? undefined;
  // Mirror the boot script's de_vw stamp on the server so returning users' <html>
  // matches before hydration (no mismatch). First visit has no cookie yet — the
  // boot script then sets it client-side, which suppressHydrationWarning covers
  // (along with the legacy localStorage theme path above).
  const initialVw = cookieStore.get("de_vw")?.value === "d" ? "d" : "m";

  return (
    <html
      lang={initialLocale}
      dir={dirFor(initialLocale)}
      className={heebo.variable}
      data-theme={initialPrefs.theme}
      data-wallpaper={initialPrefs.chatWallpaper}
      data-vw={initialVw}
      // With the meta above: never offer or apply machine translation to the app.
      translate="no"
      suppressHydrationWarning
    >
      <head>
        {/* The app has its own language picker; Chrome's "Translate page? Hebrew to
            Hebrew" bar on every launch is noise — and translating would mangle names,
            addresses and mail bodies. Chrome only reads this meta from <head>, so it
            lives HERE, not in `metadata`: Next streams metadata into <body> for
            dynamic pages, where Chrome never sees it (verified on the phone). */}
        <meta name="google" content="notranslate" />
        {/* Browsers wipe the `nonce` attribute from the DOM after applying the CSP
            (anti-exfiltration), so React reads it back as "" during hydration and
            flags a mismatch against the real nonce in the payload. Benign — the
            script already ran with its nonce. suppressHydrationWarning on <html>
            doesn't cascade here, so silence it on the element itself. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: bootScript }}
          suppressHydrationWarning
        />
      </head>
      <body>
        <Providers initialPrefs={initialPrefs} initialLocale={initialLocale}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
