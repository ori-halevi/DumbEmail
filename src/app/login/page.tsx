"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Loader2, ChevronDown, KeyRound } from "lucide-react";
import { api } from "@/lib/client/api";
import { useT } from "@/components/prefs/PrefsProvider";

export default function LoginPage() {
  const router = useRouter();
  const t = useT();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      await api.login(email.trim(), password, host, port);
      router.replace("/chats");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("login.failed"));
      setLoading(false);
    }
  }

  return (
    <div className="app-screen flex flex-col items-center justify-center px-5" style={{ background: "var(--chat-bg)" }}>
      <div
        className="w-full max-w-sm rounded-2xl p-6 shadow-xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        <div className="mb-6 flex flex-col items-center text-center">
          <div
            className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl"
            style={{ background: "var(--accent)" }}
          >
            <Mail className="h-9 w-9 text-white" />
          </div>
          <h1 className="text-2xl font-bold">DumbEmail</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
            {t("login.tagline")}
          </p>
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <Field
            icon={<Mail className="h-5 w-5" />}
            type="email"
            placeholder={t("login.email")}
            value={email}
            onChange={setEmail}
            autoComplete="username"
            required
            dir="ltr"
          />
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
                placeholder="imap.example.com"
                value={imapHost}
                onChange={setImapHost}
                dir="ltr"
                className="flex-1"
              />
              <Field
                placeholder="993"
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

        <p className="mt-4 text-center text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("login.gmailHelp")}
        </p>
      </div>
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
