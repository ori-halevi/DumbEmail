"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LogOut, Trash2, ShieldAlert, Loader2, CheckCircle2 } from "lucide-react";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { clearSnapshots } from "@/lib/client/snapshot";

// The log-out flow. Tapping "log out" no longer signs out immediately — it opens
// this dialog and offers a choice:
//   • "log out only"  — drop the session, keep the cached mailbox on the server.
//   • "erase all my data" — the right to be forgotten: permanently wipe the
//     active account and every trace of it from the server. That path shows a
//     second, explicit "are you sure?" warning, then a wiping spinner, then a
//     final screen confirming the data is gone before it lets the user leave.
type Step = "choose" | "confirm" | "working" | "done" | "error";

export function LogoutDialog({
  email,
  onClose,
}: {
  email: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { t } = usePrefs();
  const [step, setStep] = useState<Step>("choose");
  const [busy, setBusy] = useState(false);
  // After a wipe, whether another logged-in account remains active (so the "done"
  // screen words itself right and we know where to send the user).
  const [stillIn, setStillIn] = useState(false);

  // Tear down client-side caches and navigate away. `active` = another account is
  // still signed in → reboot into the app on it; otherwise go to the login page.
  function leave(active: boolean) {
    clearSnapshots();
    if (active) window.location.assign("/chats");
    else router.replace("/login");
  }

  async function justLogout() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.logout(false);
      leave(!!r.active);
    } catch {
      leave(false);
    }
  }

  async function forget() {
    if (busy) return;
    setBusy(true);
    setStep("working");
    try {
      const r = await api.forget();
      setStillIn(!!r.active);
      clearSnapshots();
      setStep("done"); // hold here so the user reads the confirmation before leaving
    } catch {
      setBusy(false);
      setStep("error");
    }
  }

  // While wiping, the sheet can't be dismissed; on the "done" screen, dismissing
  // is the same as tapping "Done" (it navigates away).
  const dismiss =
    step === "working" ? () => {} : step === "done" ? () => leave(stillIn) : onClose;

  return (
    <BottomSheet onClose={dismiss} title={step === "choose" ? t("logout.title") : undefined}>
      {step === "choose" && (
        <>
          <p className="px-4 pb-2 pt-1 text-[0.8125rem]" style={{ color: "var(--muted)" }}>
            {t("logout.chooseDesc")}
          </p>
          <ul className="py-1">
            <li>
              <SheetRow
                icon={<LogOut className="h-5 w-5" />}
                label={t("logout.justLogout")}
                sub={t("logout.justLogoutDesc")}
                onClick={justLogout}
              />
            </li>
            <li>
              <SheetRow
                icon={<Trash2 className="h-5 w-5" />}
                label={t("logout.forget")}
                sub={t("logout.forgetDesc")}
                danger
                onClick={() => setStep("confirm")}
              />
            </li>
          </ul>
        </>
      )}

      {step === "confirm" && (
        <div className="px-4 pb-1 pt-1">
          <div
            className="mb-3 flex items-center gap-2 text-[1rem] font-bold"
            style={{ color: "#ef4444" }}
          >
            <ShieldAlert className="h-5 w-5 shrink-0" />
            {t("logout.confirmTitle")}
          </div>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {t("logout.confirmBody", { email })}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <button
              onClick={forget}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-bold text-white"
              style={{ background: "#ef4444" }}
            >
              {t("logout.confirmCta")}
            </button>
            <button
              onClick={() => setStep("choose")}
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
          <p className="text-[0.9375rem] font-medium">{t("logout.working")}</p>
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <CheckCircle2 className="h-12 w-12" style={{ color: "var(--accent)" }} />
          <p className="text-[1.125rem] font-bold">{t("logout.doneTitle")}</p>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {stillIn ? t("logout.doneBodyKept", { email }) : t("logout.doneBodyOut")}
          </p>
          <button
            onClick={() => leave(stillIn)}
            className="mt-2 w-full rounded-xl py-3 text-[0.9375rem] font-bold"
            style={{ background: "var(--accent)", color: "var(--accent-text)" }}
          >
            {t("logout.doneCta")}
          </button>
        </div>
      )}

      {step === "error" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <ShieldAlert className="h-10 w-10" style={{ color: "#ef4444" }} />
          <p className="text-[0.9375rem] font-medium">{t("logout.error")}</p>
          <div className="mt-2 flex w-full flex-col gap-2">
            <button
              onClick={forget}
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
