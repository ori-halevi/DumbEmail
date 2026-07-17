"use client";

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
import { useCopyToClipboard } from "@/components/util/useCopyToClipboard";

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
        <p style={{ color: "var(--muted)" }}>
          <Rich text={t("guide.intro")} />
        </p>

        <Step
          n={1}
          icon={<ShieldCheck className="h-5 w-5" />}
          title={<Rich text={t("guide.step1.title")} />}
        >
          <p>
            <Rich text={t("guide.step1.body")} />
          </p>
          <OpenLink href={SECURITY_URL} label={t("guide.step1.open")} hint={t("guide.openHint")} />
        </Step>

        {/* Copy the app name BEFORE sending them to Google: once they're on
            Google's page the name has to be already on the clipboard, or they
            come back here mid-flow and lose their place. */}
        <Step
          n={2}
          icon={<KeyRound className="h-5 w-5" />}
          title={<Rich text={t("guide.step2.title")} />}
        >
          <p>
            <Rich text={t("guide.step2.body")} />
          </p>
          <Labeled label={t("guide.step2.nameLabel")}>
            <CopyChip text={APP_NAME} />
          </Labeled>
          <Tip title={t("guide.step2.nameTipTitle")}>
            <Rich text={t("guide.step2.nameTipBody")} />
          </Tip>
          <OpenLink href={APPPW_URL} label={t("guide.step2.open")} hint={t("guide.openHint")} />
          <Callout>{t("guide.step2.warn")}</Callout>
          <Tip title={t("guide.step2.troubleTitle")}>
            <Rich text={t("guide.step2.troubleBody")} />
            <OpenLink href={SECURITY_URL} label={t("guide.step1.open")} hint={t("guide.openHint")} subtle />
          </Tip>
        </Step>

        <Step
          n={3}
          icon={<LogIn className="h-5 w-5" />}
          title={<Rich text={t("guide.step3.title")} />}
        >
          <p>
            <Rich text={t("guide.step3.body")} />
          </p>
          {site && (
            <Labeled label={<Rich text={t("guide.step3.siteLabel")} />}>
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

// ── inline marks ───────────────────────────────────────────────────────────
// This guide is read by people who barely read English, so the three things
// that must survive *without* being read get a visual identity instead of
// prose. The dictionary carries markers for them; <Rich> renders them:
//
//   [[app]]                → our wordmark, with the icon they see on their phone
//   [[google]]             → Google, in Google's own logo colours
//   [[ui:עברית|English]]   → a label exactly as it appears on Google's screen —
//                            Hebrew first, the English underneath it, because
//                            Google's page follows the *account* language, not
//                            ours, so we can't know which one they'll be facing.
const MARK_RE = /\[\[(app|google|ui:[^\]]*)\]\]/g;

function Rich({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let cut = 0;
  for (const m of text.matchAll(MARK_RE)) {
    const at = m.index ?? 0;
    if (at > cut) out.push(text.slice(cut, at));
    const tag = m[1];
    if (tag === "app") out.push(<AppMark key={at} />);
    else if (tag === "google") out.push(<GoogleMark key={at} />);
    else {
      const [primary, english] = tag.slice("ui:".length).split("|");
      out.push(<UiLabel key={at} primary={primary} english={english} />);
    }
    cut = at + m[0].length;
  }
  if (cut < text.length) out.push(text.slice(cut));
  return <>{out}</>;
}

function AppMark() {
  return (
    <span dir="ltr" className="whitespace-nowrap font-bold" style={{ color: "var(--accent)" }}>
      <img
        src="/icon.svg?v=2"
        alt=""
        className="me-[0.2em] inline-block h-[1.05em] w-[1.05em] rounded-[0.25em] align-[-0.15em]"
      />
      {APP_NAME}
    </span>
  );
}

// Google's logo colours, in logo order. The six-letter English wordmark takes
// them as-is; a shorter spelling (Hebrew "גוגל") takes the four distinct hues,
// so the word still reads as the logo rather than as a random rainbow.
const GOOGLE_HUES = ["#4285F4", "#EA4335", "#F9AB00", "#4285F4", "#34A853", "#EA4335"];
const GOOGLE_HUES_SHORT = ["#4285F4", "#EA4335", "#F9AB00", "#34A853"];

function GoogleMark() {
  const word = useT()("brand.google");
  const letters = [...word];
  const hues = letters.length === GOOGLE_HUES.length ? GOOGLE_HUES : GOOGLE_HUES_SHORT;
  return (
    <span className="whitespace-nowrap font-bold">
      {letters.map((ch, i) => (
        <span key={i} style={{ color: hues[i % hues.length] }}>
          {ch}
        </span>
      ))}
    </span>
  );
}

function UiLabel({ primary, english }: { primary: string; english?: string }) {
  return (
    // Inline (not inline-block) + cloned decoration so a long label wraps inside
    // the paragraph instead of pushing the sheet sideways on a narrow phone.
    <span
      className="mx-[0.15em] rounded-md px-1.5 py-[0.1em] font-semibold [-webkit-box-decoration-break:clone] [box-decoration-break:clone]"
      style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
    >
      {primary}
      {english && (
        <span dir="ltr" className="ms-1 text-[0.85em] font-normal opacity-60">
          {english}
        </span>
      )}
    </span>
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
  title: React.ReactNode;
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

function Labeled({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mt-2.5">
      <div className="mb-1 text-[0.75rem] font-medium" style={{ color: "var(--muted)" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

// A collapsed aside: the answer to a question only some people will ask, kept
// out of the main path so it can't add noise to the steps everyone must follow.
function Tip({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="mt-2">
      <summary
        className="cursor-pointer text-[0.8125rem] font-medium"
        style={{ color: "var(--muted)" }}
      >
        {title}
      </summary>
      <div className="mt-1 text-[0.8125rem]" style={{ color: "var(--muted)" }}>
        {children}
      </div>
    </details>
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
  const { copied: done, copy } = useCopyToClipboard();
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
        onClick={() => copy(text)}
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
