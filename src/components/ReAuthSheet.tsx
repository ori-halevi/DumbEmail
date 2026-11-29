"use client";

import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { useReauthEmail, clearReauth, resolveReauth } from "@/lib/client/reauth";
import { isNativeShell } from "@/lib/client/shell";

// Targeted re-authentication. When a relay call fails because THIS browser is
// missing the active mailbox's saved password (AUTH_REQUIRED — e.g. localStorage
// was cleared, or an older bug dropped it), relay.ts raises a re-auth request for
// that one account. This sheet prompts for just its password and re-stores it
// locally via the normal login (which verifies it against IMAP first), instead of
// sending the user to the full sign-in page — whose "log out and back in" reflex
// tempts a FULL logout that would wipe every OTHER account's creds too.
//
// Password-only by default (the provider's IMAP host is auto-detected from the
// email, covering Gmail/Outlook/etc.); a custom-host account that can't be detected
// falls back to the full sign-in page via the link below.
export function ReAuthSheet() {
  const email = useReauthEmail();
  const { t } = usePrefs();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!email) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const pw = password.trim();
    if (!pw) {
      setErr(t("reauth.missingPassword"));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      // Verifies the password against IMAP and re-stores it in the email-keyed creds
      // map; the account is already in the session, so this just refreshes it.
      await api.login(email!, pw);
      // Release the request that raised this sheet — it retries itself with the
      // new password (see withReauthRetry in relay.ts). This used to be a
      // `window.location.reload()`, which was the only way the sheet had to make
      // the failed call happen again: it took the whole screen down to recover
      // one request, and in the app that reads as a crash.
      resolveReauth(true);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : t("reauth.missingPassword"));
      setBusy(false);
    }
  }

  return (
    <BottomSheet onClose={() => !busy && clearReauth()} title={t("reauth.title")}>
      <form onSubmit={submit} className="px-4 pb-2 pt-1">
        <div
          className="mb-3 flex items-start gap-2 text-[0.8125rem] leading-relaxed"
          style={{ color: "var(--muted)" }}
        >
          <KeyRound className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
          <span className="min-w-0 flex-1 break-words">{t(isNativeShell() ? "reauth.bodyNative" : "reauth.body", { email })}</span>
        </div>

        <label className="mb-1 block text-[0.75rem] font-semibold" style={{ color: "var(--muted)" }}>
          {t("reauth.passwordLabel")}
        </label>
        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          autoComplete="current-password"
          className="w-full rounded-xl px-3 py-3 text-[0.9375rem] outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
          dir="ltr"
        />

        {err && (
          <div className="mt-2 text-[0.8125rem]" style={{ color: "#ef4444" }}>
            {err}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-[0.9375rem] font-bold"
          style={{ background: "var(--accent)", color: "var(--accent-text)" }}
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {t("reauth.submit")}
        </button>

        <button
          type="button"
          onClick={() => {
            clearReauth();
            window.location.assign("/login");
          }}
          className="mt-2 w-full rounded-xl py-2.5 text-[0.8125rem] font-medium"
          style={{ color: "var(--muted)" }}
        >
          {t("reauth.fullLogin")}
        </button>
      </form>
    </BottomSheet>
  );
}
