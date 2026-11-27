"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Mail,
  Loader2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  BookOpen,
  Globe,
  Check,
  Eye,
  EyeOff,
  ShieldCheck,
  AlertTriangle,
  HelpCircle,
  Download,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { isNativeShell } from "@/lib/client/shell";
import { suppressErrorToasts } from "@/lib/client/toast";
import { clearSnapshots } from "@/lib/client/snapshot";
import { shouldOfferInstall, dismissInstallOffer } from "@/lib/client/pwa";
import { AccountRow } from "@/components/AccountRow";
import { ConnectGuide } from "@/components/ConnectGuide";
import { InstallSheet } from "@/components/pwa/InstallSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { Flag } from "@/components/ui/Flag";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import type { SessionAccountDTO } from "@/lib/api/dto";
import type { LangPref } from "@/lib/prefs/prefs";

// Languages offered on the first screen, mirroring Settings and the welcome
// screen. "system" follows the device language (the default) and shows a globe
// instead of a flag — so a newcomer who can't read the current language can fix
// that before they do anything else.
const LANGS: LangPref[] = ["system", "he", "en"];
const LANG_FLAG: Record<LangPref, "il" | "us" | null> = { system: null, he: "il", en: "us" };

export function LoginForm() {
  const router = useRouter();
  const { t, prefs, setLang, locale } = usePrefs();
  const [langOpen, setLangOpen] = useState(false);
  // "Add account" mode: reached from the profile menu while already logged in.
  // Same form, but it keeps the other accounts and offers a way back.
  const adding = useSearchParams().get("add") === "1";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // A 16-char app password is pasted, not typed from memory — being able to peek
  // is how you catch a stray space or a half-paste before it fails the login.
  const [showPassword, setShowPassword] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A credential failure (wrong / regular password) gets its own explanatory
  // panel instead of the terse red error — the moment people finally read.
  const [authFailed, setAuthFailed] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  // The task-framed opener the guide leads with, set by whichever entry opened it
  // (the password help-card vs. the after-failure panel). null = generic intro.
  const [guideLead, setGuideLead] = useState<string | null>(null);

  const openGuide = (lead: string | null) => {
    setGuideLead(lead);
    setShowGuide(true);
  };

  // Install-as-an-app offer. Eligibility (mobile browser, not already installed,
  // not previously dismissed) is resolved on the client after mount to avoid an
  // SSR mismatch. The offer surfaces twice: a slim banner on entry, and — more
  // firmly — a sheet right after a successful login. Never while adding a second
  // account (that user already lives in the app).
  const [canOffer, setCanOffer] = useState(false);
  const [bannerHidden, setBannerHidden] = useState(false);
  const [installSheet, setInstallSheet] = useState<null | "banner" | "postlogin">(null);
  useEffect(() => {
    if (!adding) setCanOffer(shouldOfferInstall());
  }, [adding]);

  // After login, hand off to the app — unless we're pausing to offer the install
  // (the caller has already verified eligibility).
  const goToApp = () => {
    if (adding) window.location.assign("/chats");
    else router.replace("/chats");
  };

  // Accounts already connected in this session. A user can land on /login while
  // still signed in elsewhere (an old bookmark, a stray nav, or "add account") —
  // surface those so they can jump straight back in instead of re-typing a password.
  const [accounts, setAccounts] = useState<SessionAccountDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    // SILENCED, because on a FIRST RUN this call is supposed to fail: there is
    // no session, /api/me answers 401, and the catch below is the whole
    // handling — the plain login form is the right screen either way.
    //
    // The request layer toasts every non-2xx app-wide, and /api/me's 401 body
    // is `{account:null}` with no `error`, so it surfaced as the bare "שגיאה
    // (401)". Signing in is a CLIENT navigation, so that banner then rode into
    // the chat list and sat there — a brand-new user's first sight of the app,
    // seconds after handing over their mail password.
    //
    // Second instance of one pattern: a call that is EXPECTED to 401 before
    // sign-in, whose caller handles it by ignoring it, while the request layer
    // shouts. The other was the preferences pull in PrefsProvider. If you add a
    // third pre-auth call, wrap it the same way.
    suppressErrorToasts(() =>
      api
        .me()
        .then((r) => {
          if (!alive) return;
          if (r.accounts?.length) setAccounts(r.accounts);
          if (r.activeId) setActiveId(r.activeId);
        })
        .catch(() => {
          /* not signed in — the plain login form is all that's needed */
        }),
    );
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
    setAuthFailed(false);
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
      // Signed in. On a fresh mobile login, offer the app install now — the value
      // ("keep it on your phone") is concrete, and on Android the session carries
      // straight into the installed app. The sheet's actions hand off to goToApp.
      if (canOffer) {
        setLoading(false);
        setInstallSheet("postlogin");
        return;
      }
      // When adding an account, hard-navigate so the app (and its prefs/theme)
      // re-boots for the newly-active account.
      goToApp();
    } catch (err) {
      // On a rate-limit (too many attempts on this IP or this account), append the
      // concrete wait the server told us, so the user knows to pause instead of
      // hammering the form and extending the lockout.
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSec) {
        setError(`${err.message} (~${err.retryAfterSec}s)`);
      } else if (err instanceof ApiError && err.code === "AUTH_INVALID") {
        // The credentials were rejected by the real mailbox — overwhelmingly this
        // is someone who entered their everyday password. Swap the terse error for
        // a panel that names that likely cause and offers the guide.
        setAuthFailed(true);
      } else {
        setError(err instanceof Error ? err.message : t("login.failed"));
      }
      setLoading(false);
    }
  }

  return (
    // Column shell with a dedicated scroll area. The card is centred when it fits
    // but the area scrolls the moment it doesn't (advanced IMAP open, an error, a
    // long connected-accounts list, a short/landscape viewport, or a large font
    // scale) — so the top of the card AND the submit button are ALWAYS reachable.
    // Centring directly on a fixed-height .app-screen, as before, silently clipped
    // overflow with no way to scroll to it.
    <div className="app-screen relative flex flex-col" style={{ background: "var(--chat-bg)" }}>
      {/* Language switch — a discreet globe pinned in the top corner, identical to
          the welcome screen. A globe (not a flag/word) reads as "language" no
          matter which tongue the screen is currently in. */}
      {/* Back sits on the TOP BAR, level with the language chip, rather than
          inside the form. As the form's first child it owned a whole row of its
          own and pushed everything below it down a floor — on the one screen
          where a second account is being added and the form is already long. */}
      {(adding || accounts.length > 0) && (
        <button
          type="button"
          onClick={() => router.replace("/chats")}
          aria-label={t("common.back")}
          className="absolute start-4 top-[max(0.875rem,env(safe-area-inset-top))] z-10 flex h-9 w-9 items-center justify-center rounded-full transition-transform active:scale-90"
          style={{
            border: "1px solid var(--border)",
            background: "color-mix(in srgb, var(--chat-panel) 75%, transparent)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
          }}
        >
          <ChevronRight className="h-5 w-5 rtl:rotate-0 ltr:rotate-180" />
        </button>
      )}

      <button
        type="button"
        onClick={() => setLangOpen(true)}
        aria-label={t("settings.language")}
        className="absolute end-4 top-[max(0.875rem,env(safe-area-inset-top))] z-10 flex h-9 items-center gap-1.5 rounded-full px-2.5 transition-transform active:scale-95"
        style={{
          border: "1px solid var(--border)",
          background: "color-mix(in srgb, var(--chat-panel) 75%, transparent)",
          backdropFilter: "blur(8px)",
          WebkitBackdropFilter: "blur(8px)",
        }}
      >
        <Globe className="h-4 w-4" style={{ color: "var(--muted)" }} />
        <Flag code={locale === "he" ? "il" : "us"} className="h-[13px] w-[18px] rounded-[2px]" />
      </button>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(3rem,env(safe-area-inset-top))]">
          {/* NO CARD ON A PHONE. A panel floating inside the screen costs two
              gutters and a border on a display that is already a card, and it
              squeezed the form: the tagline wrapped to three lines and every
              control shrank. It also made the step AFTER it — the welcome
              screen, which is full-bleed — look like a different app.

              On a wide screen a centred panel is exactly right, so it comes back
              at `sm`, where there is width to spend. */}
          <div className="w-full sm:rounded-3xl sm:border sm:border-[var(--border)] sm:bg-[var(--chat-panel)] sm:p-6 sm:shadow-xl">
            {/* Install-as-app hint — a slim, ignorable banner (the strong offer is
                the post-login sheet). Tapping it opens that same sheet; the ×
                hides it for this session only. */}
            {canOffer && !bannerHidden && accounts.length === 0 && (
              <div
                className="mb-4 flex items-center gap-2 rounded-xl p-2 pe-1"
                style={{
                  background: "color-mix(in srgb, var(--accent) 10%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--accent) 26%, transparent)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setInstallSheet("banner")}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                >
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white"
                    style={{ background: "var(--accent)" }}
                  >
                    <Download className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.8125rem] font-bold leading-tight">
                      {t("install.bannerTitle")}
                    </span>
                    <span className="block truncate text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                      {t("install.bannerSub")}
                    </span>
                  </span>
                  <span className="shrink-0 text-[0.8125rem] font-bold" style={{ color: "var(--accent)" }}>
                    {t("install.bannerCta")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setBannerHidden(true)}
                  aria-label={t("install.bannerDismiss")}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors active:bg-black/10"
                  style={{ color: "var(--muted)" }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="mb-6 flex flex-col items-center text-center">
              <img
                src="/icon.svg?v=2"
                alt="DumbEmail"
                className="mb-3 h-16 w-16 rounded-2xl"
                style={{ boxShadow: "0 10px 30px color-mix(in srgb, var(--accent) 28%, transparent)" }}
              />
              <h1 className="text-2xl font-bold leading-tight">
                {adding ? t("login.addTitle") : "DumbEmail"}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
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
                type={showPassword ? "text" : "password"}
                placeholder={t("login.password")}
                value={password}
                onChange={(v) => {
                  setPassword(v);
                  // Editing the password dismisses the "wrong password" panel —
                  // they're acting on the advice, don't keep scolding them.
                  if (authFailed) setAuthFailed(false);
                }}
                autoComplete="current-password"
                required
                dir="ltr"
                trailing={
                  password ? (
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
                      className="flex h-8 w-8 items-center justify-center rounded-full transition-transform active:scale-90"
                      style={{ color: "var(--muted)" }}
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  ) : undefined
                }
              />
              {/* The load-bearing element of this whole screen. People conflate the
                  app password with their everyday one and type the wrong thing; a
                  passive gray hint here got skipped (their own report). So it's an
                  active, tinted card that leads with the NEGATION and offers the
                  guide. Amber = "careful", but the CTA is the accent so it still
                  reads as help. It's colour-prominent yet hierarchy-secondary to
                  Sign in, so the expert who already has a password just pastes and
                  ignores it. Hidden once a login actually fails — the failure panel
                  below says the same thing, more pointedly, and two amber cards with
                  the same CTA is just noise. */}
              {!authFailed && (
                <PwHelpCard
                  title={t("login.pwCardTitle")}
                  body={t("login.pwCardBody")}
                  cta={t("login.getPasswordCta")}
                  onOpen={() => openGuide(t("guide.leadField"))}
                />
              )}

              <button
                type="button"
                onClick={() => setAdvanced((v) => !v)}
                className="flex items-center gap-1 self-start rounded-lg px-1 py-0.5 text-xs transition-colors"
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

              {authFailed ? (
                <AuthFailPanel
                  title={t("login.failTitle")}
                  body={t("login.failBody")}
                  cta={t("login.getPasswordCta")}
                  onOpen={() => openGuide(t("guide.leadFail"))}
                />
              ) : (
                error && (
                  <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
                    {error}
                  </div>
                )
              )}

              <button
                type="submit"
                disabled={loading}
                className="mt-1 flex h-11 items-center justify-center gap-2 rounded-xl font-semibold text-white transition-transform active:scale-[0.98] disabled:opacity-60"
                style={{
                  background: "var(--accent)",
                  boxShadow: "0 8px 22px color-mix(in srgb, var(--accent) 38%, transparent)",
                }}
              >
                {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : t("login.submit")}
              </button>
            </form>

            {/* The guide used to have a second, generic entry button here. It's
                gone: the password help-card above is the single, contextual door
                to the same guide — two doors to one place only split attention. */}

            {/* Security reassurance, not fine print — a shield makes it read as
                "you're safe", which is the actual worry at a password box. */}
            <div
              className="mt-4 flex items-start justify-center gap-1.5 text-center text-xs leading-relaxed"
              style={{ color: "var(--muted)" }}
            >
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t(isNativeShell() ? "login.gmailHelpNative" : "login.gmailHelp")}</span>
            </div>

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
        </div>
      </div>

      {/* Language sheet — opened by the corner globe. Same rows as the Settings /
          welcome-screen language picker, so the choice feels native to the app. */}
      {langOpen && (
        <BottomSheet onClose={() => setLangOpen(false)} title={t("settings.language")}>
          <ul className="mx-3 mb-2 overflow-hidden rounded-2xl" style={{ background: "var(--chat-bg)" }}>
            {LANGS.map((l, i) => {
              const selected = prefs.lang === l;
              const flag = LANG_FLAG[l];
              return (
                <li key={l} style={i > 0 ? { borderTop: "1px solid var(--border)" } : undefined}>
                  <SheetRow
                    icon={
                      flag ? (
                        <Flag code={flag} className="h-[18px] w-6" />
                      ) : (
                        <Globe className="h-5 w-5" style={{ color: "var(--muted)" }} />
                      )
                    }
                    label={t(`lang.${l}`)}
                    trailing={selected ? <Check className="h-5 w-5" style={{ color: "var(--accent)" }} /> : undefined}
                    onClick={() => {
                      setLang(l);
                      setLangOpen(false);
                    }}
                  />
                </li>
              );
            })}
          </ul>
        </BottomSheet>
      )}

      {showGuide && (
        <ConnectGuide
          lead={guideLead ?? undefined}
          onClose={() => {
            setShowGuide(false);
            setGuideLead(null);
          }}
        />
      )}

      {installSheet && (
        <InstallSheet
          // A soft close: from the banner it just dismisses; after login it hands
          // off to the app (they're already signed in).
          onClose={() => {
            const post = installSheet === "postlogin";
            setInstallSheet(null);
            if (post) goToApp();
          }}
          // "Continue in the browser" — remember it so neither entry nags again,
          // then (after login) proceed into the app.
          onDismiss={() => {
            const post = installSheet === "postlogin";
            dismissInstallOffer();
            setCanOffer(false);
            setInstallSheet(null);
            if (post) goToApp();
          }}
        />
      )}
    </div>
  );
}

// The password help-card — the screen's primary teaching moment. Amber caution
// (leads with what the password ISN'T), accent CTA (offers the fix).
function PwHelpCard({
  title,
  body,
  cta,
  onOpen,
}: {
  title: string;
  body: string;
  cta: string;
  onOpen: () => void;
}) {
  return (
    <div
      className="-mt-1 rounded-xl p-3"
      style={{
        background: `color-mix(in srgb, ${WARN} 12%, var(--chat-panel))`,
        border: `1px solid color-mix(in srgb, ${WARN} 42%, transparent)`,
      }}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: WARN }} />
        <div className="min-w-0">
          <div className="text-[0.8125rem] font-bold" style={{ color: "var(--fg)" }}>
            {title}
          </div>
          <div className="mt-0.5 text-[0.75rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {body}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="mt-2.5 flex min-h-10 w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-[0.8125rem] font-bold text-white transition-transform active:scale-[0.98]"
        style={{ background: "var(--accent)" }}
      >
        <BookOpen className="h-4 w-4 shrink-0" />
        {cta}
      </button>
    </div>
  );
}

// Shown after a login is rejected by the mailbox. Same offer as the help-card,
// but framed as an answer to what just went wrong ("did you enter the regular
// password?") — the moment people actually read.
function AuthFailPanel({
  title,
  body,
  cta,
  onOpen,
}: {
  title: string;
  body: string;
  cta: string;
  onOpen: () => void;
}) {
  return (
    <div
      className="rounded-xl p-3"
      style={{
        background: `color-mix(in srgb, ${WARN} 14%, var(--chat-panel))`,
        border: `1px solid color-mix(in srgb, ${WARN} 50%, transparent)`,
      }}
    >
      <div className="flex items-start gap-2">
        <HelpCircle className="mt-0.5 h-5 w-5 shrink-0" style={{ color: WARN }} />
        <div className="min-w-0">
          <div className="text-sm font-bold" style={{ color: "var(--fg)" }}>
            {title}
          </div>
          <div className="mt-0.5 text-[0.8125rem] leading-relaxed" style={{ color: "var(--muted)" }}>
            {body}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="mt-2.5 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-bold text-white transition-transform active:scale-[0.98]"
        style={{ background: "var(--accent)" }}
      >
        <BookOpen className="h-4 w-4 shrink-0" />
        {cta}
      </button>
    </div>
  );
}

// Amber that mixes into whatever theme is active (matches the guide's Callout),
// rather than a fixed light swatch that glares out of the dark themes.
const WARN = "#f59e0b";

function Field({
  icon,
  trailing,
  value,
  onChange,
  className,
  ...rest
}: {
  icon?: React.ReactNode;
  trailing?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  className?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <div
      className={`flex items-center gap-2 rounded-xl border px-3 transition-colors border-[color:var(--border)] focus-within:border-[color:var(--accent)] ${className ?? ""}`}
      style={{ background: "var(--chat-bg)" }}
    >
      {icon && <span style={{ color: "var(--muted)" }}>{icon}</span>}
      <input
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full min-w-0 bg-transparent text-sm outline-none"
      />
      {trailing && <span className="shrink-0">{trailing}</span>}
    </div>
  );
}
