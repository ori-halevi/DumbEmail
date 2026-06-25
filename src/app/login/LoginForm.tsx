"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Mail, Loader2, ChevronDown, ChevronRight, KeyRound, BookOpen } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { clearSnapshots } from "@/lib/client/snapshot";
import { AccountRow } from "@/components/AccountRow";
import { ConnectGuide } from "@/components/ConnectGuide";
import { useT } from "@/components/prefs/PrefsProvider";
import type { SessionAccountDTO } from "@/lib/api/dto";

export function LoginForm() {
  const router = useRouter();
  const t = useT();
  // "Add account" mode: reached from the profile menu while already logged in.
  // Same form, but it keeps the other accounts and offers a way back.
  const adding = useSearchParams().get("add") === "1";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  // Accounts already connected in this session. A user can land on /login while
  // still signed in elsewhere (an old bookmark, a stray nav, or "add account") —
  // surface those so they can jump straight back in instead of re-typing a password.
  const [accounts, setAccounts] = useState<SessionAccountDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((r) => {
        if (!alive) return;
        if (r.accounts?.length) setAccounts(r.accounts);
        if (r.activeId) setActiveId(r.activeId);
      })
      .catch(() => {
        /* not signed in — the plain login form is all that's needed */
      });
    return () => {
      alive = false;
    };
  }, []);

  async function switchTo(id: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.switchAccount(id);
      clearSnapshots();
      window.location.assign("/chats");
    } catch {
      setError(t("profile.switchFailed"));
      setBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const host = advanced && imapHost.trim() ? imapHost.trim() : undefined;
    // Only forward a port if it's a sane number; otherwise let the server pick
    // the provider default rather than passing NaN/garbage downstream.
    const portNum = advanced ? Number(imapPort) : NaN;
    const port =
      Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : undefined;
    if (advanced && imapPort.trim() && port === undefined) {
      setError(t("login.invalidPort"));
      return;
    }
    setLoading(true);
    try {
      // Most users are on Gmail — if they typed just the local part (no "@"),
      // assume @gmail.com. The moment they type an "@" (any other domain), honour
      // exactly what they wrote.
      const raw = email.trim();
      const fullEmail = raw.includes("@") ? raw : `${raw}@gmail.com`;
      await api.login(fullEmail, password, host, port);
      // When adding an account, hard-navigate so the app (and its prefs/theme)
      // re-boots for the newly-active account.
      if (adding) window.location.assign("/chats");
      else router.replace("/chats");
    } catch (err) {
      // On a rate-limit (too many attempts on this IP or this account), append the
      // concrete wait the server told us, so the user knows to pause instead of
      // hammering the form and extending the lockout.
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSec) {
        setError(`${err.message} (~${err.retryAfterSec}s)`);
      } else {
        setError(err instanceof Error ? err.message : t("login.failed"));
      }
      setLoading(false);
    }
  }

  return (
    <div className="app-screen flex flex-col items-center justify-center px-5" style={{ background: "var(--chat-bg)" }}>
      <div
        className="w-full max-w-sm rounded-2xl p-6 shadow-xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        {(adding || accounts.length > 0) && (
          <button
            type="button"
            onClick={() => router.replace("/chats")}
            className="-ms-1 mb-2 flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
            aria-label={t("common.back")}
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
        <div className="mb-6 flex flex-col items-center text-center">
          <img
            src="/icon.svg?v=2"
            alt="DumbEmail"
            className="mb-3 h-16 w-16 rounded-2xl"
          />
          <h1 className="text-2xl font-bold">
            {adding ? t("login.addTitle") : "DumbEmail"}
          </h1>
          <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
            {adding ? t("login.addTagline") : t("login.tagline")}
          </p>
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <Field
            icon={<Mail className="h-5 w-5" />}
            type="text"
            inputMode="email"
            placeholder={t("login.email")}
            value={email}
            onChange={setEmail}
            autoComplete="username"
            required
            dir="ltr"
          />
          {email.trim() && !email.includes("@") && (
            <p className="-mt-2 px-1 text-[0.6875rem]" style={{ color: "var(--muted)" }} dir="ltr">
              {t("login.assumedAddress", { email: `${email.trim()}@gmail.com` })}
            </p>
          )}
          <Field
            icon={<KeyRound className="h-5 w-5" />}
            type="password"
            placeholder={t("login.password")}
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            required
            dir="ltr"
          />

          <button
            type="button"
            onClick={() => setAdvanced((v) => !v)}
            className="flex items-center gap-1 self-start text-xs"
            style={{ color: "var(--muted)" }}
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${advanced ? "rotate-180" : ""}`} />
            {t("login.advanced")}
          </button>
          {advanced && (
            <div className="flex gap-2">
              <Field
                placeholder={t("login.imapHost")}
                value={imapHost}
                onChange={setImapHost}
                dir="ltr"
                className="flex-1"
              />
              <Field
                placeholder={t("login.imapPort")}
                value={imapPort}
                onChange={setImapPort}
                dir="ltr"
                className="w-20"
                inputMode="numeric"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-1 flex h-11 items-center justify-center gap-2 rounded-xl font-semibold text-white disabled:opacity-60"
            style={{ background: "var(--accent)" }}
          >
            {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : t("login.submit")}
          </button>
        </form>

        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-semibold active:opacity-80"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        >
          <BookOpen className="h-5 w-5" />
          {t("guide.open")}
        </button>

        <p className="mt-3 text-center text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("login.gmailHelp")}
        </p>

        {/* Accounts already signed in this session — an escape hatch back into
            the app for someone who hit /login by mistake. */}
        {accounts.length > 0 && (
          <div className="-mx-6 mt-4" style={{ borderTop: "1px solid var(--border)" }}>
            <div
              className="px-4 pb-1 pt-3 text-start text-[0.75rem] font-semibold uppercase tracking-wide"
              style={{ color: "var(--muted)" }}
            >
              {t("login.connected")}
            </div>
            <ul className="pb-1">
              {accounts.map((a) => (
                <li key={a.id}>
                  <AccountRow
                    account={a}
                    active={a.id === activeId}
                    disabled={busy}
                    onClick={() => switchTo(a.id)}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {showGuide && <ConnectGuide onClose={() => setShowGuide(false)} />}
    </div>
  );
}

function Field({
  icon,
  value,
  onChange,
  className,
  ...rest
}: {
  icon?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <div
      className={`flex items-center gap-2 rounded-xl px-3 ${className ?? ""}`}
      style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
    >
      {icon && <span style={{ color: "var(--muted)" }}>{icon}</span>}
      <input
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full bg-transparent text-sm outline-none"
      />
    </div>
  );
}
