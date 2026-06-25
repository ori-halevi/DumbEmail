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
}catch(e){}})();`;

const heebo = Heebo({
  subsets: ["hebrew", "latin"],
  variable: "--font-app",
  display: "swap",
});

export const metadata: Metadata = {
  title: "DumbEmail",
  description: "המייל שלך כמו צ'אט — שיחות לפי איש קשר.",
  applicationName: "DumbEmail",
  appleWebApp: { capable: true, title: "DumbEmail", statusBarStyle: "default" },
  icons: { icon: "/icon.svg?v=2", apple: "/icons/apple-touch-icon.png?v=2" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Allow zoom — disabling it is an accessibility barrier for low-vision users.
  maximumScale: 5,
  userScalable: true,
  // Matches the default (Midnight) header; the prefs provider updates this at runtime.
  themeColor: "#232c47",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Resolve the initial language + theme on the server so the first paint is
  // already correct (no flash) for returning users.
  const cookieStore = await cookies();
  const initialPrefs: Prefs = {
    ...DEFAULT_PREFS,
    ...parsePrefsCookie(cookieStore.get(PREFS_COOKIE)?.value),
  };
  const accept = (await headers()).get("accept-language");
  const initialLocale = resolveLocale(initialPrefs.lang, localeFromAcceptLanguage(accept));

  return (
    <html
      lang={initialLocale}
      dir={dirFor(initialLocale)}
      className={heebo.variable}
      data-theme={initialPrefs.theme}
      data-wallpaper={initialPrefs.chatWallpaper}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: bootScript }} />
      </head>
      <body>
        <Providers initialPrefs={initialPrefs} initialLocale={initialLocale}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
