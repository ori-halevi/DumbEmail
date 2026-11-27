"use client";

import { useEffect } from "react";

import { isNativeShell } from "@/lib/client/shell";

// Registers the PWA service worker once, after load, in production only (a SW in
// dev fights Next's HMR). Renders nothing.
//
// NOT in the Android app. The service worker exists to make a BROWSER behave
// like an app — an offline shell, a home-screen icon, the Web Share Target.
// Inside the APK all of that is the shell's job, and the page is talking to a
// server on 127.0.0.1 that is in the same process: putting a cache between them
// buys nothing and adds a layer that can serve a stale page after an app update.
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (isNativeShell()) return;
    if (!("serviceWorker" in navigator)) return;
    const onLoad = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        /* registration failures are non-fatal — the app still works online */
      });
    };
    window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);
  return null;
}
