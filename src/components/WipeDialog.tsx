"use client";

import { useState } from "react";
import { ShieldAlert, Loader2, CheckCircle2 } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { clientWipe } from "@/lib/client/db/client-db";
import { clearSnapshots } from "@/lib/client/snapshot";
import { LEGACY_THEME_KEY } from "@/lib/prefs/prefs";
import { keepOnlyDevicePrefs } from "@/lib/client/prefs-cookie";
import { isNativeShell } from "@/lib/client/shell";

// "Fresh start" wipe. Clears EVERYTHING the user's data lives in — the server
// cache + prefs (api.wipe), the browser's OPFS store (clientWipe), the instant-
// paint snapshots (clearSnapshots), and the prefs cookie — but deliberately KEEPS
// the session, the account row, and the browser-held credentials, so the user
// stays signed in (no re-login, no re-approval). api.wipe() also clears the
// onboarding gate (started_at → NULL), so the reload lands on the clean "fresh
// start" screen and waits for an explicit tap — it does NOT immediately re-stream
// the mailbox, which is the whole point of a fresh start. Distinct from
// logout/forget on purpose.
type Step = "confirm" | "working" | "done" | "error";

export function WipeDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const { t } = usePrefs();
  const [step, setStep] = useState<Step>("confirm");
  const [busy, setBusy] = useState(false);

  /**
   * Drop the ACCOUNT half of the cached preferences, and keep the device half.
   *
   * A fresh start is about the mailbox — the cached mail, the server's copy of
   * the account's settings. It is not a request to forget that this person
   * prefers a dark app in Hebrew, which is a property of the device and of
   * their eyes, not of the data being wiped. So the theme, the language and the
   * wallpaper survive, and the cookie is rewritten rather than deleted.
   *
   * (Deleting it outright used to be the behaviour, and after the device/account
   * split it no longer even achieved what its comment claimed: the localStorage
   * mirror put the theme straight back, so the only visible effect was a flash
   * of default light on the way through.)
   */
  function clearPrefsClientState() {
    try {
      keepOnlyDevicePrefs();
      localStorage.removeItem(LEGACY_THEME_KEY);
    } catch {
      /* storage unavailable — DB defaults still win on reload */
    }
  }

  async function wipe() {
    if (busy) return;
    setBusy(true);
    setStep("working");
    try {
      // Server first: if it fails we abort with the browser store intact, rather
      // than leave the user half-wiped.
      await api.wipe();
      await clientWipe(); // drop the OPFS store (rebuilt on the next explicit start)
      clearSnapshots(); // instant-paint snapshots + SW cache
      clearPrefsClientState();
      setStep("done");
    } catch {
      setBusy(false);
      setStep("error");
    }
  }

  // Reload into a clean, still-signed-in app. The kept credentials + active-account
  // anchor make the first sync re-fetch this same mailbox into the empty store.
  function reload() {
    window.location.assign("/chats");
  }

  const dismiss = step === "working" ? () => {} : step === "done" ? reload : onClose;

  return (
    <BottomSheet onClose={dismiss} title={step === "confirm" ? t("wipe.title") : undefined}>
      {step === "confirm" && (
        <div className="px-4 pb-1 pt-1">
          <div
            className="mb-3 flex items-start gap-2 text-[1rem] font-bold"
            style={{ color: "#ef4444" }}
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
            <span className="min-w-0 break-words">{t("wipe.confirmTitle")}</span>
          </div>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {t(isNativeShell() ? "wipe.confirmBodyNative" : "wipe.confirmBody", { email })}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <button
              onClick={wipe}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-bold text-white"
              style={{ background: "#ef4444" }}
            >
              {t("wipe.confirmCta")}
            </button>
            <button
              onClick={onClose}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-medium"
              style={{ border: "1px solid var(--border)" }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}

      {step === "working" && (
        <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Loader2 className="h-8 w-8 animate-spin" style={{ color: "#ef4444" }} />
          <p className="text-[0.9375rem] font-medium">{t("wipe.working")}</p>
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <CheckCircle2 className="h-12 w-12" style={{ color: "var(--accent)" }} />
          <p className="text-[1.125rem] font-bold">{t("wipe.doneTitle")}</p>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {t("wipe.doneBody")}
          </p>
          <button
            onClick={reload}
            className="mt-2 w-full rounded-xl py-3 text-[0.9375rem] font-bold"
            style={{ background: "var(--accent)", color: "var(--accent-text)" }}
          >
            {t("wipe.doneCta")}
          </button>
        </div>
      )}

      {step === "error" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <ShieldAlert className="h-10 w-10" style={{ color: "#ef4444" }} />
          <p className="text-[0.9375rem] font-medium">{t("wipe.error")}</p>
          <div className="mt-2 flex w-full flex-col gap-2">
            <button
              onClick={wipe}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-bold text-white"
              style={{ background: "#ef4444" }}
            >
              {t("common.retry")}
            </button>
            <button
              onClick={onClose}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-medium"
              style={{ border: "1px solid var(--border)" }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
