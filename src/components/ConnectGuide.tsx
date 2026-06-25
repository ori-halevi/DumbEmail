"use client";

import { useState } from "react";
import {
  ShieldCheck,
  KeyRound,
  LogIn,
  ExternalLink,
  Copy,
  Check,
  AlertTriangle,
} from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useT } from "@/components/prefs/PrefsProvider";

// Friendly, step-by-step onboarding for a brand-new user: how to get a Google
// App Password and sign in. Every external page has an "open in a new tab"
// button, and the bits you must type (app name, the site URL) have one-tap copy.
const SECURITY_URL = "https://myaccount.google.com/security";
const APPPW_URL = "https://myaccount.google.com/apppasswords";
const APP_NAME = "DumbEmail";

export function ConnectGuide({ onClose }: { onClose: () => void }) {
  const t = useT();
  // The live origin, so the shareable address always matches the real domain
  // even if it changes in the future.
  const site = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <BottomSheet onClose={onClose} title={t("guide.title")}>
      <div className="px-4 pb-4 pt-1 text-[0.875rem] leading-relaxed">
        <p style={{ color: "var(--muted)" }}>{t("guide.intro")}</p>

        <Step n={1} icon={<ShieldCheck className="h-5 w-5" />} title={t("guide.step1.title")}>
          <p>{t("guide.step1.body")}</p>
          <OpenLink href={SECURITY_URL} label={t("guide.step1.open")} hint={t("guide.openHint")} />
        </Step>

        <Step n={2} icon={<KeyRound className="h-5 w-5" />} title={t("guide.step2.title")}>
          <p>{t("guide.step2.body")}</p>
          <OpenLink href={APPPW_URL} label={t("guide.step2.open")} hint={t("guide.openHint")} />
          <Labeled label={t("guide.step2.nameLabel")}>
            <CopyChip text={APP_NAME} />
          </Labeled>
          <Callout>{t("guide.step2.warn")}</Callout>
          <details className="mt-2">
            <summary className="cursor-pointer text-[0.8125rem] font-medium" style={{ color: "var(--muted)" }}>
              {t("guide.step2.troubleTitle")}
            </summary>
            <p className="mt-1 text-[0.8125rem]" style={{ color: "var(--muted)" }}>
              {t("guide.step2.troubleBody")}
            </p>
            <OpenLink href={SECURITY_URL} label={t("guide.step1.open")} hint={t("guide.openHint")} subtle />
          </details>
        </Step>

        <Step n={3} icon={<LogIn className="h-5 w-5" />} title={t("guide.step3.title")}>
          <p>{t("guide.step3.body")}</p>
          {site && (
            <Labeled label={t("guide.step3.siteLabel")}>
              <CopyChip text={site} />
            </Labeled>
          )}
        </Step>

        <button
          onClick={onClose}
          className="mt-5 flex h-11 w-full items-center justify-center rounded-xl font-semibold text-white active:opacity-90"
          style={{ background: "var(--accent)" }}
        >
          {t("guide.step3.done")}
        </button>
      </div>
    </BottomSheet>
  );
}

function Step({
  n,
  icon,
  title,
  children,
}: {
  n: number;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className="mt-4 rounded-xl p-3"
      style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
    >
      <div className="mb-1.5 flex items-center gap-2">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.8125rem] font-bold text-white"
          style={{ background: "var(--accent)" }}
        >
          {n}
        </span>
        <span style={{ color: "var(--accent)" }}>{icon}</span>
        <span className="text-[0.9375rem] font-bold">{title}</span>
      </div>
      <div className="ps-9 text-[0.84375rem]">{children}</div>
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-2.5">
      <div className="mb-1 text-[0.75rem] font-medium" style={{ color: "var(--muted)" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

function OpenLink({
  href,
  label,
  hint,
  subtle,
}: {
  href: string;
  label: string;
  hint: string;
  subtle?: boolean;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={hint}
      className="mt-2 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-[0.8125rem] font-semibold active:opacity-80"
      style={
        subtle
          ? { background: "var(--chat-panel)", border: "1px solid var(--border)" }
          : { background: "var(--accent)", color: "#fff" }
      }
    >
      <ExternalLink className="h-4 w-4" />
      {label}
    </a>
  );
}

function CopyChip({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard?.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      /* clipboard blocked — the text is selectable as a fallback */
    }
  }
  return (
    <div className="flex items-stretch gap-2">
      <code
        className="min-w-0 flex-1 select-all truncate rounded-lg px-3 py-2 text-[0.8125rem]"
        dir="ltr"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        {text}
      </code>
      <button
        type="button"
        onClick={copy}
        className="flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[0.8125rem] font-semibold active:opacity-80"
        style={{
          background: done ? "#16a34a" : "var(--chat-panel)",
          color: done ? "#fff" : undefined,
          border: "1px solid var(--border)",
        }}
      >
        {done ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        {done ? t("guide.copied") : t("guide.copy")}
      </button>
    </div>
  );
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="mt-2.5 flex items-start gap-2 rounded-lg p-2.5 text-[0.8125rem] font-medium"
      style={{ background: "#fef3c7", color: "#92400e" }}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
