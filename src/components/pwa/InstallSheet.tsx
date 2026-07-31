"use client";

import { useSyncExternalStore } from "react";
import { Download, Share, MoreVertical, PlusSquare } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useT } from "@/components/prefs/PrefsProvider";
import {
  canPromptInstall,
  subscribeInstall,
  promptInstall,
  getPlatform,
} from "@/lib/client/pwa";

// The "add to home screen" offer. One-tap on Chromium/Android (the captured
// beforeinstallprompt); a short instruction on iOS, which has no install API.
// The caller decides what "installed / continue" do (navigate on, or just close)
// — this component only knows how to make the offer.
export function InstallSheet({
  onClose,
  onDismiss,
}: {
  // A soft close (backdrop / ✕ / a completed install) — parent proceeds without
  // recording a permanent choice.
  onClose: () => void;
  // "Continue in the browser" — a deliberate, remembered "don't offer again".
  onDismiss: () => void;
}) {
  const t = useT();
  // Re-render when a one-tap prompt becomes available (it can arm after mount).
  const canPrompt = useSyncExternalStore(subscribeInstall, canPromptInstall, () => false);
  const platform = getPlatform();

  async function onInstall() {
    const outcome = await promptInstall();
    // Accepted → the app is installing; proceed. Dismissed → leave the sheet up so
    // they can still read the manual route or choose to continue in the browser.
    if (outcome === "accepted") onClose();
  }

  return (
    <BottomSheet onClose={onClose} title={t("install.sheetTitle")}>
      <div className="px-4 pb-4 pt-1">
        {/* Branded header — the icon they'll get on their home screen, so the offer
            is recognisably about THIS app. dir=ltr keeps the wordmark intact. */}
        <div className="mb-3 flex flex-col items-center text-center">
          <img
            src="/icon.svg?v=2"
            alt=""
            className="mb-2 h-16 w-16 rounded-2xl"
            style={{ boxShadow: "0 10px 30px color-mix(in srgb, var(--accent) 28%, transparent)" }}
          />
          <span dir="ltr" className="text-lg font-bold" style={{ color: "#5b78f0" }}>
            DumbEmail
          </span>
        </div>

        <p className="text-center text-[0.875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("install.sheetBody")}
        </p>

        {canPrompt ? (
          // Chromium/Android: the real one-tap install.
          <button
            type="button"
            onClick={onInstall}
            className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[0.9375rem] font-bold text-white transition-transform active:scale-[0.98]"
            style={{
              background: "var(--accent)",
              boxShadow: "0 8px 22px color-mix(in srgb, var(--accent) 38%, transparent)",
            }}
          >
            <Download className="h-5 w-5" />
            {t("install.installBtn")}
          </button>
        ) : (
          // iOS (always) and Android before a prompt arms: show the manual route.
          <InstructionCard platform={platform} text={t(platform === "ios" ? "install.iosSteps" : "install.androidSteps")} />
        )}

        <button
          type="button"
          onClick={onDismiss}
          className="mt-3 h-11 w-full rounded-xl text-[0.875rem] font-semibold transition-colors"
          style={{ color: "var(--muted)" }}
        >
          {t("install.continueBrowser")}
        </button>
      </div>
    </BottomSheet>
  );
}

// A quiet, tinted "here's where the button is" card. The platform icon mirrors
// the real control they're hunting for (iOS Share box, Android overflow ⋮).
function InstructionCard({ platform, text }: { platform: string; text: string }) {
  const Icon = platform === "ios" ? Share : MoreVertical;
  return (
    <div
      className="mt-4 flex items-start gap-2.5 rounded-xl p-3 text-[0.875rem] leading-relaxed"
      style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
    >
      <span className="mt-0.5 flex shrink-0 items-center gap-0.5" style={{ color: "var(--accent)" }}>
        <Icon className="h-5 w-5" />
        {platform === "ios" && <PlusSquare className="h-4 w-4" />}
      </span>
      <span>{text}</span>
    </div>
  );
}
