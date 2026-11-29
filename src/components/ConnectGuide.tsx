"use client";

import {
  ShieldCheck,
  KeyRound,
  LogIn,
  ExternalLink,
  Copy,
  Check,
  Eye,
  AlertTriangle,
} from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useT, useLocale } from "@/components/prefs/PrefsProvider";
import { useCopyToClipboard } from "@/components/util/useCopyToClipboard";
import { needsShellToOpen, openExternal } from "@/lib/client/external-links";
import { pushToast } from "@/lib/client/toast";

// Friendly, step-by-step onboarding for a brand-new user: how to get a Google
// App Password and sign in. Every external page has an "open in a new tab"
// button, and the bits you must type (app name, the site URL) have one-tap copy.
const SECURITY_URL = "https://myaccount.google.com/security";
const APPPW_URL = "https://myaccount.google.com/apppasswords";
const APP_NAME = "DumbEmail";

// The wording on Google's OWN screens, in both languages. These are quotes of
// someone else's product, not our copy — they don't belong in our dictionary,
// because they don't change when *our* locale changes: Google's page follows
// the account language, so a Hebrew user can land on either one. Copied verbatim
// from Google's Hebrew help pages (support.google.com ?hl=iw) — never paraphrase
// them, or the reader won't find the words they're hunting for.
type GoogleLabel = { he: string; en: string };
const GOOGLE_LABELS = {
  signIn: { he: "אופן הכניסה לחשבון Google", en: "How you sign in to Google" },
  twoStep: { he: "אימות דו-שלבי", en: "2-Step Verification" },
  appPasswords: { he: "סיסמאות לאפליקציות", en: "App passwords" },
  create: { he: "יצירה", en: "Create" },
  recoveryEmail: { he: "אימייל לשחזור", en: "Recovery email" },
} as const satisfies Record<string, GoogleLabel>;

export function ConnectGuide({ onClose, lead }: { onClose: () => void; lead?: string }) {
  const t = useT();
  return (
    <BottomSheet onClose={onClose} title={t("guide.title")}>
      <div className="px-4 pb-4 pt-1 text-[0.875rem] leading-relaxed">
        {/* A task-framed opener, set by whoever opened the guide (the password
            help-card, or the after-failure panel) — so the reader lands on
            "here's how to get the thing you're stuck on", not a cold definition. */}
        {lead && (
          <div
            className="mb-3 rounded-xl p-3 font-medium"
            style={{
              background: "color-mix(in srgb, var(--accent) 12%, var(--chat-panel))",
              border: "1px solid color-mix(in srgb, var(--accent) 40%, transparent)",
            }}
          >
            <Rich text={lead} />
          </div>
        )}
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
          <ScreenLabels labels={[GOOGLE_LABELS.signIn, GOOGLE_LABELS.twoStep]} />
          <p className="mt-2.5">
            <Rich text={t("guide.step1.after")} />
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
          <p className="mt-2.5">
            <Rich text={t("guide.step2.after")} />
          </p>
          <ScreenLabels labels={[GOOGLE_LABELS.appPasswords, GOOGLE_LABELS.create]} />
          <OpenLink href={APPPW_URL} label={t("guide.step2.open")} hint={t("guide.openHint")} />
          <Callout>{t("guide.step2.warn")}</Callout>
          <Tip title={t("guide.step2.troubleTitle")}>
            <Rich text={t("guide.step2.troubleBody")} />
            <ScreenLabels labels={[GOOGLE_LABELS.recoveryEmail]} />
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

// ── quoting Google's screen ────────────────────────────────────────────────
// The reader is hunting for a specific string on someone else's page, and we
// can't know which language that page will be in. So both languages are shown —
// but each on its OWN line, with its own `dir`. An English run inline in a
// Hebrew sentence is the one thing that must never happen here: the bidi
// algorithm reorders it, the line-break tears the two halves apart, and the
// result is unreadable to exactly the reader this guide exists for.
function ScreenLabels({ labels }: { labels: readonly GoogleLabel[] }) {
  const t = useT();
  const he = useLocale() === "he";
  return (
    <div
      className="mt-2.5 rounded-lg p-2.5"
      style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
    >
      <div
        className="mb-1.5 flex items-center gap-1.5 text-[0.75rem] font-medium"
        style={{ color: "var(--muted)" }}
      >
        <Eye className="h-3.5 w-3.5 shrink-0" />
        {t("guide.onScreen")}
      </div>
      <ul className="flex flex-col gap-1.5">
        {labels.map((l) => (
          // Both lines sit on the reading edge of the *page* (the wrapper keeps
          // the page direction); the inner span only fixes the direction of the
          // characters inside it.
          <li
            key={l.en}
            className="rounded-md px-2 py-1.5"
            style={{ background: "var(--chat-bg)" }}
          >
            <div className="font-semibold">
              <span dir={he ? "rtl" : "ltr"}>{he ? l.he : l.en}</span>
            </div>
            <div className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
              <span dir={he ? "ltr" : "rtl"}>{he ? l.en : l.he}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── inline marks ───────────────────────────────────────────────────────────
// This guide is read by people who barely read English, so the two names in the
// prose get a visual identity instead of being words to decode. The dictionary
// carries markers; <Rich> renders them:
//
//   [[app]]     → our wordmark, with the icon they already see on their phone
//   [[google]]  → Google, in Google's own logo colours
//   **text**    → emphasis, for the one term the whole guide hangs on
//
// Screen labels are deliberately NOT a mark — see <ScreenLabels> above.
const MARK_RE = /\[\[(app|google)\]\]|\*\*(.+?)\*\*/g;

function Rich({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let cut = 0;
  for (const m of text.matchAll(MARK_RE)) {
    const at = m.index ?? 0;
    if (at > cut) out.push(text.slice(cut, at));
    if (m[1]) out.push(m[1] === "app" ? <AppMark key={at} /> : <GoogleMark key={at} />);
    else out.push(<strong key={at}>{m[2]}</strong>);
    cut = at + m[0].length;
  }
  if (cut < text.length) out.push(text.slice(cut));
  return <>{out}</>;
}

// The icon's own blue — deliberately NOT var(--accent). A logo that changes
// colour with the theme stops working as a logo: this mark exists so a reader
// who can't decode the letters still recognises the same badge that's on their
// home screen, and on the green/purple themes an accent-tinted name next to the
// blue icon reads as two different things.
const BRAND = "#5b78f0";

function AppMark() {
  return (
    <span dir="ltr" className="whitespace-nowrap font-bold" style={{ color: BRAND }}>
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
      {/* Barely indented: on a narrow phone, aligning the body under the title
          text would cost ~10% of the line width, and Hebrew prose needs it more
          than the alignment is worth. The card and the badge already scope the step. */}
      <div className="ps-1 text-[0.875rem]">{children}</div>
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

/**
 * "Go do this bit at Google."
 *
 * THE DEVICE BROWSER, NOT A CUSTOM TAB — the one place in the app that asks for
 * it. Everywhere else a link leaving the app is a thing you glance at and come
 * back from, so it floats over us in a Custom Tab with a ✕. This is the
 * opposite: the person is going to Google to DO something (turn on 2-Step
 * Verification, create an app password), and the guide expects them to come
 * back here mid-flow to read the next step and copy the app name. A Custom Tab
 * is a sheet over our window, so every trip back to DumbEmail takes Google's
 * page away and the return starts it over — on a page where they may be partway
 * through a verification. A real browser window is its own entry in recents and
 * survives the round trip, however many times they make it.
 *
 * On the web the anchor already does exactly that, so the click is left alone
 * (see in-app-links.ts: taking over external links in a browser opened them
 * twice).
 *
 * WALL TO WALL, not hugging its label. It is the one thing to DO in the step, and
 * a full-width bar with its content centred is the shape a phone user already
 * knows for that — it is also the geometry of this sheet's own "done" button and
 * of the <CopyChip> row above it, so the step reads as a column of actions
 * rather than three different kinds of control. Centred (not start-aligned)
 * because a stretched bar whose label clings to one edge looks like a mistake,
 * and `justify-center` mirrors for free.
 */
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
  const t = useT();
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={hint}
      onClick={(e) => {
        // In a browser: nothing to do, and doing something is worse.
        if (!needsShellToOpen()) return;
        // The shell has to open it either way (a WebView has no second window),
        // so swallow the click before the answer arrives — and if nothing came
        // up, say so rather than leave a dead button.
        e.preventDefault();
        void openExternal(href, "browser").then((opened) => {
          if (!opened) pushToast({ kind: "warning", message: t("link.openFailed") });
        });
      }}
      className="mt-2.5 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-center text-[0.8125rem] font-semibold active:opacity-80"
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

// Amber that mixes into whatever theme is active, rather than the fixed
// light-mode swatch that used to glare out of the four dark themes.
const WARN = "#f59e0b";

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="mt-2.5 flex items-start gap-2 rounded-lg p-2.5 text-[0.8125rem] font-medium"
      style={{
        background: `color-mix(in srgb, ${WARN} 13%, var(--chat-panel))`,
        border: `1px solid color-mix(in srgb, ${WARN} 45%, transparent)`,
        color: "var(--fg)",
      }}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: WARN }} />
      <span>{children}</span>
    </div>
  );
}
