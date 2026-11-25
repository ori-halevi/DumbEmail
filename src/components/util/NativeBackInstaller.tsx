"use client";

import { useEffect } from "react";
import { isNativeShell } from "@/lib/client/shell";
import { installNativeBack } from "@/lib/client/native-back";
import { installNativeFontScale } from "@/lib/client/native-font-scale";
import { credsReady } from "@/lib/client/creds";

/**
 * Wires the page to the native shell, once, app-wide, in the Android build:
 * the hardware Back button, the system font-size setting, and the Keystore-held
 * mailbox credentials.
 *
 * <p>It has to exist from the first paint, not from the first overlay. The
 * native side consumes every Back press and asks the page what it means; with
 * no handler installed it falls back to backgrounding the app. That fallback is
 * correct at the root and wrong anywhere else, so a screen that happened to
 * register nothing would drop the user out of the app instead of stepping back
 * up the spine.
 *
 * <p>Renders nothing, and does nothing at all in a browser.
 */
export function NativeBackInstaller() {
  useEffect(() => {
    if (!isNativeShell()) return;
    installNativeBack();
    installNativeFontScale();
    // Start reading the Keystore now rather than on the first relay call, so
    // the hydration is already done by the time anything needs credentials.
    void credsReady();
  }, []);
  return null;
}
