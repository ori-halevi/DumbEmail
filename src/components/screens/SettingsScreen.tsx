"use client";

import { useState } from "react";
import {
  User,
  Palette,
  Globe,
  RefreshCw,
  MessageSquare,
  ShieldCheck,
  Database,
  Info,
  Check,
  Loader2,
  LogOut,
  Mail,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { Avatar } from "@/components/Avatar";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { THEMES, type ThemeKey } from "@/lib/themes";
import { SYNC_INTERVALS, type LangPref, type SyncInterval } from "@/lib/prefs/prefs";
import { avatarColor, displayNameFor } from "@/lib/utils";

const APP_VERSION = "0.1.0";

const STATUS_COLOR: Record<string, { color: string; bg: string }> = {
  active: { color: "#15803d", bg: "#dcfce7" },
  pending: { color: "#b45309", bg: "#fef3c7" },
  suspended: { color: "#b91c1c", bg: "#fee2e2" },
  error: { color: "#b91c1c", bg: "#fee2e2" },
};
const STATUS_KEY: Record<string, "admin.status.active" | "admin.status.pending" | "admin.status.suspended" | "admin.status.error"> = {
  active: "admin.status.active",
  pending: "admin.status.pending",
  suspended: "admin.status.suspended",
  error: "admin.status.error",
};

const LANGS: LangPref[] = ["system", "he", "en"];

// The personal area — a modern-messenger Settings page, but every option maps to
// something real about *email* (no faked chat features). Preferences are synced
// to the account via the prefs provider; the display name is saved directly.
export function SettingsScreen({
  email,
  displayName,
  status,
  imapHost,
  imapPort,
  lastSyncAt,
}: {
  email: string;
  displayName: string | null;
  status: string;
  imapHost: string;
  imapPort: number;
  lastSyncAt: number | null;
}) {
  const router = useRouter();
  const { prefs, t, locale, setLang, setTheme, update } = usePrefs();

  const [name, setName] = useState(displayName ?? "");
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const shownName = displayNameFor(displayName, email);
  const statusColor = STATUS_COLOR[status] ?? STATUS_COLOR.error;

  function when(ms: number | null): string {
    if (!ms) return t("common.none");
    return new Date(ms).toLocaleString(locale === "he" ? "he-IL" : "en-US", {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function saveName() {
    setSavingName(true);
    setNameSaved(false);
    try {
      await api.updateProfile({ displayName: name.trim() });
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 2000);
    } catch {
      /* keep the field as-is; user can retry */
    } finally {
      setSavingName(false);
    }
  }

  async function syncNow() {
    setSyncing(true);
    setSyncNote(null);
    try {
      const { newCount } = await api.sync();
      setSyncNote(newCount > 0 ? t("chats.added", { count: newCount }) : t("chats.allUpToDate"));
    } catch {
      setSyncNote(t("chats.syncFailed"));
    } finally {
      setSyncing(false);
    }
  }

  async function logout() {
    try {
      await api.logout();
    } finally {
      router.replace("/login");
    }
  }

  return (
    <div className="app-screen mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      <Header back backHref="/chats" title={t("settings.title")} subtitle={t("settings.subtitle")} />

      <div className="scroll-area flex-1 overflow-y-auto pb-8">
        {/* Profile card */}
        <div className="flex items-center gap-3 px-4 py-5" style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}>
          <Avatar name={shownName} color={avatarColor(email)} email={email} size={60} />
          <div className="min-w-0">
            <div className="truncate text-[18px] font-bold">{shownName}</div>
            <div className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="ltr">{email}</div>
          </div>
        </div>

        {/* Account */}
        <Section icon={<User className="h-4 w-4" />} title={t("settings.section.account")}>
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <label className="mb-1 block text-[12px] font-medium" style={{ color: "var(--muted)" }}>
              {t("settings.account.displayName")}
            </label>
            <div className="flex items-center gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("settings.account.displayNamePlaceholder")}
                dir="auto"
                className="h-10 flex-1 rounded-lg px-3 text-sm outline-none"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
              />
              <button
                onClick={saveName}
                disabled={savingName || name.trim() === (displayName ?? "").trim()}
                className="flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--accent)" }}
              >
                {savingName ? <Loader2 className="h-4 w-4 animate-spin" /> : nameSaved ? <Check className="h-4 w-4" /> : null}
                {nameSaved ? t("common.saved") : t("common.save")}
              </button>
            </div>
            <p className="mt-1 text-[11px]" style={{ color: "var(--muted)" }}>
              {t("settings.account.displayNameHint")}
            </p>
          </div>
          <InfoRow icon={<Mail className="h-4 w-4" />} label={t("settings.account.email")} value={<span dir="ltr">{email}</span>} />
          <InfoRow
            icon={<ShieldCheck className="h-4 w-4" />}
            label={t("settings.account.status")}
            value={
              <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: statusColor.bg, color: statusColor.color }}>
                {t(STATUS_KEY[status] ?? "admin.status.error")}
              </span>
            }
          />
          <InfoRow icon={<Database className="h-4 w-4" />} label={t("settings.account.connection")} value={<span dir="ltr">{imapHost}:{imapPort}</span>} />
          <InfoRow icon={<RefreshCw className="h-4 w-4" />} label={t("settings.account.lastSync")} value={when(lastSyncAt)} last />
        </Section>

        {/* Appearance */}
        <Section icon={<Palette className="h-4 w-4" />} title={t("settings.section.appearance")}>
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[13px] font-medium">{t("settings.theme")}</div>
            <div className="flex flex-wrap gap-2">
              {THEMES.map((th) => {
                const selected = prefs.theme === th.key;
                return (
                  <button
                    key={th.key}
                    onClick={() => setTheme(th.key as ThemeKey)}
                    aria-pressed={selected}
                    className="flex items-center gap-2 rounded-full py-1.5 pe-3 ps-1.5 text-[13px]"
                    style={{ border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`, background: selected ? "var(--chat-panel)" : "transparent" }}
                  >
                    <span className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-full" style={{ background: th.swatch.bg }} aria-hidden>
                      <span className="h-3 w-3 rounded-full" style={{ background: th.swatch.bubble, boxShadow: `0 0 0 2px ${th.swatch.accent}` }} />
                    </span>
                    {t(`theme.${th.key}`)}
                    {selected && <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center gap-2 text-[13px] font-medium">
              <Globe className="h-4 w-4" style={{ color: "var(--muted)" }} />
              {t("settings.language")}
            </div>
            <div className="flex flex-wrap gap-2">
              {LANGS.map((l) => {
                const selected = prefs.lang === l;
                return (
                  <button
                    key={l}
                    onClick={() => setLang(l)}
                    aria-pressed={selected}
                    className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px]"
                    style={{ border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`, background: selected ? "var(--chat-panel)" : "transparent" }}
                  >
                    {t(`lang.${l}`)}
                    {selected && <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />}
                  </button>
                );
              })}
            </div>
          </div>
        </Section>

        {/* Sync & notifications */}
        <Section icon={<RefreshCw className="h-4 w-4" />} title={t("settings.section.sync")}>
          <ToggleRow
            label={t("settings.sync.auto")}
            hint={t("settings.sync.autoHint")}
            on={prefs.autoSync}
            onChange={(v) => update({ autoSync: v })}
          />
          <div className="px-4 py-3" style={{ opacity: prefs.autoSync ? 1 : 0.5 }}>
            <div className="mb-2 text-[13px] font-medium">{t("settings.sync.interval")}</div>
            <div className="flex flex-wrap gap-2">
              {SYNC_INTERVALS.map((sec) => {
                const selected = prefs.syncIntervalSec === sec;
                return (
                  <button
                    key={sec}
                    disabled={!prefs.autoSync}
                    onClick={() => update({ syncIntervalSec: sec as SyncInterval })}
                    aria-pressed={selected}
                    className="rounded-full px-3 py-1.5 text-[13px]"
                    style={{ border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`, background: selected ? "var(--accent)" : "transparent", color: selected ? "#fff" : "var(--fg)" }}
                  >
                    {t(`settings.sync.int.${sec}`)}
                  </button>
                );
              })}
            </div>
          </div>
        </Section>

        {/* Chats & composing */}
        <Section icon={<MessageSquare className="h-4 w-4" />} title={t("settings.section.chats")}>
          <ToggleRow
            label={t("settings.chats.enterToSend")}
            hint={t("settings.chats.enterToSendHint")}
            on={prefs.enterToSend}
            onChange={(v) => update({ enterToSend: v })}
          />
          <div className="px-4 py-3">
            <div className="mb-1 text-[13px] font-medium">{t("settings.chats.signature")}</div>
            <textarea
              value={prefs.signature}
              onChange={(e) => update({ signature: e.target.value.slice(0, 2000) })}
              placeholder={t("settings.chats.signaturePlaceholder")}
              dir="auto"
              rows={3}
              className="w-full resize-none rounded-lg px-3 py-2 text-sm outline-none"
              style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
            />
            <p className="mt-1 text-[11px]" style={{ color: "var(--muted)" }}>
              {t("settings.chats.signatureHint")}
            </p>
          </div>
        </Section>

        {/* Privacy */}
        <Section icon={<ShieldCheck className="h-4 w-4" />} title={t("settings.section.privacy")}>
          <InfoRow
            icon={<ShieldCheck className="h-4 w-4" />}
            label={t("settings.privacy.remoteImages")}
            value={<span style={{ color: "#15803d" }}>{t("common.on")}</span>}
            hint={t("settings.privacy.remoteImagesHint")}
            last
          />
        </Section>

        {/* Data & storage */}
        <Section icon={<Database className="h-4 w-4" />} title={t("settings.section.data")}>
          <div className="px-4 py-3">
            <p className="mb-3 text-[12px]" style={{ color: "var(--muted)" }}>{t("settings.data.hint")}</p>
            <button
              onClick={syncNow}
              disabled={syncing}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
              style={{ border: "1px solid var(--border)" }}
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {t("settings.data.syncNow")}
            </button>
            {syncNote && <p className="mt-2 text-[12px]" style={{ color: "var(--muted)" }}>{syncNote}</p>}
          </div>
        </Section>

        {/* About */}
        <Section icon={<Info className="h-4 w-4" />} title={t("settings.section.about")}>
          <div className="px-4 py-3">
            <div className="text-[15px] font-bold">{t("app.name")}</div>
            <p className="mt-0.5 text-[12px]" style={{ color: "var(--muted)" }}>{t("settings.about.tagline")}</p>
            <p className="mt-2 text-[12px]" style={{ color: "var(--muted)" }}>
              {t("settings.about.version")} {APP_VERSION}
            </p>
          </div>
        </Section>

        {/* Log out */}
        <div className="px-4 py-5">
          <button
            onClick={logout}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl font-semibold"
            style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "#ef4444" }}
          >
            <LogOut className="h-5 w-5" />
            {t("common.logout")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-3">
      <div className="flex items-center gap-2 px-4 pb-1.5 text-[12px] font-semibold uppercase tracking-wide" style={{ color: "var(--accent)" }}>
        {icon}
        {title}
      </div>
      <div style={{ background: "var(--chat-panel)", borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
        {children}
      </div>
    </section>
  );
}

function InfoRow({
  icon,
  label,
  value,
  hint,
  last,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint?: string;
  last?: boolean;
}) {
  return (
    <div className="px-4 py-3" style={last ? undefined : { borderBottom: "1px solid var(--border)" }}>
      <div className="flex items-center gap-3">
        <span style={{ color: "var(--muted)" }}>{icon}</span>
        <span className="flex-1 text-[14px]">{label}</span>
        <span className="text-[13px]" style={{ color: "var(--muted)" }}>{value}</span>
      </div>
      {hint && <p className="mt-1 ps-7 text-[11px]" style={{ color: "var(--muted)" }}>{hint}</p>}
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  on,
  onChange,
}: {
  label: string;
  hint?: string;
  on: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-[11px]" style={{ color: "var(--muted)" }}>{hint}</div>}
      </div>
      <Toggle on={on} onChange={onChange} />
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
      style={{ background: on ? "var(--accent)" : "var(--border)" }}
    >
      <span
        className="absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all"
        style={{ insetInlineStart: on ? "1.5rem" : "0.125rem" }}
      />
    </button>
  );
}
