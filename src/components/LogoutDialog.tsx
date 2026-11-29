"use client";

import { useState } from "react";

import { isNativeShell } from "@/lib/client/shell";
import { useRouter } from "next/navigation";
import { LogOut, Trash2, ShieldAlert, Loader2, CheckCircle2, Inbox } from "lucide-react";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { clearSnapshots, clearAccountSnapshot } from "@/lib/client/snapshot";

// The log-out flow. Tapping "log out" no longer signs out immediately — it opens
// this dialog and offers a choice:
//   • "log out only"  — drop the session, keep the cached mailbox on the server.
//   • "erase all my data" — the right to be forgotten: permanently wipe the
//     active account and every trace of it from the server. That path shows a
//     second, explicit "are you sure?" warning, then a wiping spinner, then a
//     final screen confirming the data is gone before it lets the user leave.
//
// Either path ends by clearing this device's local cache. If THAT fails (the OPFS
// store is locked by another open tab), we stop at a "wipeFailed" screen rather than
// silently leaving the cached mailbox behind — exactly the trace the user wanted gone.
type Step = "choose" | "confirm" | "working" | "done" | "error" | "wipeFailed";

export function LogoutDialog({
  email,
  onClose,
}: {
  email: string;
  onClose: () => void;
}) {
  // The erase flow describes what is about to be destroyed, so it has to be
  // exact. The hosted wording promises deletion "from our servers" and an
  // account that then "waits for re-approval" — in the app there are no servers
  // of ours and no approval to wait for. Everything it erases is on this phone.
  const native = isNativeShell();
  const router = useRouter();
  const { t } = usePrefs();
  const [step, setStep] = useState<Step>("choose");
  const [busy, setBusy] = useState(false);
  // After a wipe, whether another logged-in account remains active (so the "done"
  // screen words itself right and we know where to send the user).
  const [stillIn, setStillIn] = useState(false);
  // Which path we're on — picks the spinner's wording and where a successful retry
  // goes (forget → the "done" confirmation; logout → straight out).
  const [flow, setFlow] = useState<"logout" | "forget">("logout");
  // The teardown to (re)run: the server-confirmed account that left + whether another
  // stays signed in. Stashed so the "try again" button on wipeFailed can replay it.
  const [leaving, setLeaving] = useState<{ email: string; active: boolean } | null>(null);

  // Erase this device's cached copy of the account that just left. The OPFS SQLite
  // store holds the FULL cached mailbox, so leaving it behind would defeat the whole
  // point of "log out without a trace" on a shared/borrowed device.
  //   • active=true  — another mailbox is still signed in → scoped teardown: drop ONLY
  //     the leaving account's snapshot + OPFS rows, so the sibling account keeps its
  //     cache and just keeps working.
  //   • active=false — the user is fully signed out → wipe everything (all snapshots,
  //     the SW page shells, the entire OPFS store).
  // (Stored credentials are torn down with the same scoping inside api.logout/forget.)
  //
  // `leavingEmail` is the account the SERVER actually removed/erased (its response's
  // `removed`/`email`), NOT the dialog's `email` prop — they normally match, but if
  // the active account was switched in another tab while this sheet was open, the prop
  // is stale. Scoping snapshot + OPFS to the server-reported address keeps all three
  // client teardowns (creds, snapshot, OPFS) agreeing on the same mailbox.
  //
  // Returns true once the local cache is gone; false if the OPFS wipe failed. The
  // localStorage clears are best-effort (they swallow their own errors) — the OPFS
  // wipe is the one that matters for "no traces", so its success is what we report.
  async function tearDownClient(leavingEmail: string, active: boolean): Promise<boolean> {
    try {
      if (active) {
        clearAccountSnapshot(leavingEmail);
        const { clientWipeAccount } = await import("@/lib/client/db/client-db");
        await clientWipeAccount(leavingEmail);
      } else {
        clearSnapshots();
        const { clientWipe } = await import("@/lib/client/db/client-db");
        await clientWipe();
      }
      return true;
    } catch {
      // Almost always: the OPFS store's exclusive VFS handle is held by another open
      // tab of the app, so this worker can't open it to wipe. Report failure so the
      // caller can ask the user to close the other tab and retry — better than
      // silently leaving the cached mailbox on a shared device.
      return false;
    }
  }

  // Navigate away. `active` = another account is still signed in → reboot into the
  // app on it; otherwise go to the login page. Pure navigation: the cache teardown
  // already ran (right after the server op) so this can't leave data behind.
  function leave(active: boolean) {
    if (active) window.location.assign("/chats");
    else router.replace("/login");
  }

  async function justLogout() {
    if (busy) return;
    setFlow("logout");
    setBusy(true);
    setStep("working");
    let target = { email, active: false };
    try {
      // Pass the dialog's own `email` so the server logs out exactly the mailbox the
      // user is looking at — not whatever the active pointer happens to be.
      const r = await api.logout(false, email);
      target = { email: r.removed ?? email, active: !!r.active };
    } catch {
      // Logout request failed — clear locally anyway and fall back to the login page.
    }
    setLeaving(target);
    if (await tearDownClient(target.email, target.active)) leave(target.active);
    else {
      setBusy(false);
      setStep("wipeFailed");
    }
  }

  async function forget() {
    if (busy) return;
    setFlow("forget");
    setBusy(true);
    setStep("working");
    try {
      // Erase exactly the account this dialog names, not the active one.
      const r = await api.forget(email);
      const target = { email: r.email ?? email, active: !!r.active };
      setStillIn(target.active);
      setLeaving(target);
      // Tear down the local cache NOW (not deferred to leave()), so even closing the
      // tab on the confirmation screen leaves no trace of the just-erased account.
      if (await tearDownClient(target.email, target.active)) {
        setStep("done"); // hold here so the user reads the confirmation before leaving
      } else {
        setBusy(false);
        setStep("wipeFailed");
      }
    } catch {
      setBusy(false);
      setStep("error");
    }
  }

  // Replay the local teardown after a wipeFailed (the user closed the offending tab).
  // On success, route as the original flow would have: forget → its confirmation,
  // logout → straight out. The server side already happened; only the device is left.
  async function retryWipe() {
    if (busy || !leaving) return;
    setBusy(true);
    setStep("working");
    const ok = await tearDownClient(leaving.email, leaving.active);
    setBusy(false);
    if (!ok) {
      setStep("wipeFailed");
    } else if (flow === "forget") {
      setStep("done");
    } else {
      leave(leaving.active);
    }
  }

  // Give up on clearing the device and just navigate away (the user accepts the
  // leftover cache, or there's no other tab to close). Server state is already gone.
  function leaveAnyway() {
    leave(leaving?.active ?? false);
  }

  // While wiping, the sheet can't be dismissed; on the "done" screen, dismissing is
  // the same as tapping "Done"; on "wipeFailed", dismissing means "leave anyway".
  const dismiss =
    step === "working"
      ? () => {}
      : step === "done"
        ? () => leave(stillIn)
        : step === "wipeFailed"
          ? leaveAnyway
          : onClose;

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
                sub={t(native ? "logout.justLogoutDescNative" : "logout.justLogoutDesc")}
                subWrap
                onClick={justLogout}
              />
            </li>
            <li>
              <SheetRow
                icon={<Trash2 className="h-5 w-5" />}
                label={t("logout.forget")}
                sub={t(native ? "logout.forgetDescNative" : "logout.forgetDesc")}
                danger
                subWrap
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
            {t(native ? "logout.confirmBodyNative" : "logout.confirmBody", { email })}
          </p>
          {/* The single most reassuring fact, pulled out of the warning paragraph into
              its own callout: this only erases OUR cached copy — the real mailbox at the
              provider is never touched (the deletion path issues no IMAP delete/expunge). */}
          <div
            className="mt-3 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[0.8125rem] leading-relaxed"
            style={{ borderColor: "var(--border)", color: "var(--muted)" }}
          >
            <Inbox className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="min-w-0 flex-1 break-words">{t(native ? "logout.mailboxSafeNative" : "logout.mailboxSafe")}</span>
          </div>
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
          <p className="text-[0.9375rem] font-medium">
            {flow === "forget" ? t(native ? "logout.workingNative" : "logout.working") : t("logout.loggingOut")}
          </p>
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <CheckCircle2 className="h-12 w-12" style={{ color: "var(--accent)" }} />
          <p className="text-[1.125rem] font-bold">{t("logout.doneTitle")}</p>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {stillIn ? t(native ? "logout.doneBodyKeptNative" : "logout.doneBodyKept", { email }) : t(native ? "logout.doneBodyOutNative" : "logout.doneBodyOut")}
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

      {step === "wipeFailed" && (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <ShieldAlert className="h-10 w-10" style={{ color: "#f59e0b" }} />
          <p className="text-[1.0625rem] font-bold">{t("logout.wipeFailedTitle")}</p>
          <p className="text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {t(native ? "logout.wipeFailedBodyNative" : "logout.wipeFailedBody")}
          </p>
          <div className="mt-2 flex w-full flex-col gap-2">
            <button
              onClick={retryWipe}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-bold"
              style={{ background: "var(--accent)", color: "var(--accent-text)" }}
            >
              {t("logout.wipeRetry")}
            </button>
            <button
              onClick={leaveAnyway}
              className="w-full rounded-xl py-3 text-[0.9375rem] font-medium"
              style={{ border: "1px solid var(--border)" }}
            >
              {t("logout.leaveAnyway")}
            </button>
          </div>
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
