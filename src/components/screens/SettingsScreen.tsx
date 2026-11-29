"use client";

import { isNativeShell } from "@/lib/client/shell";
import { useState } from "react";
import Link from "next/link";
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
  Type,
  Plus,
  Trash2,
  Eraser,
  ChevronLeft,
  RotateCcw,
} from "lucide-react";
import { Header } from "@/components/Header";
import { useScreenBack } from "@/components/util/useBackClose";
import { Avatar } from "@/components/Avatar";
import { AppLink } from "@/components/AppLink";
import { LogoutDialog } from "@/components/LogoutDialog";
import { WipeDialog } from "@/components/WipeDialog";
import { Flag } from "@/components/ui/Flag";
import { ExpandedComposer } from "@/components/screens/ExpandedComposer";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import { textToHtml } from "@/lib/mail/outgoing";

/** A signature body as HTML. Bodies saved before signatures were rich are
 *  plain text, so anything with no tag in it is read as text and escaped —
 *  the same rule as activeSignatureHtml, and the only migration there is. */
function signatureBodyHtml(body: string): string {
  if (!body) return "";
  return /<[a-z][\s\S]*>/i.test(body) ? body : textToHtml(body);
}
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { useSyncHealth } from "@/lib/client/sync-health";
import { THEMES, type ThemeKey } from "@/lib/themes";
import { WALLPAPERS, type WallpaperKey } from "@/lib/wallpapers";
import {
  SYNC_INTERVALS,
  UNDO_SECONDS,
  COMPOSE_FONTS,
  COMPOSE_SIZES,
  fontFamilyFor,
  type LangPref,
  type SyncInterval,
  type UndoSeconds,
  type ComposeSize,
  type SignatureItem,
} from "@/lib/prefs/prefs";
import { avatarColor, displayNameFor } from "@/lib/utils";
import { STATUS_COLOR, STATUS_KEY } from "@/lib/client/account-status";
import { formatDateTime } from "@/lib/client/format";

const APP_VERSION = "0.1.0";

const LANGS: LangPref[] = ["system", "he", "en"];
const LANG_FLAG: Record<LangPref, "il" | "us" | null> = { system: null, he: "il", en: "us" };
const COMPOSE_PRESET_COLORS = [
  "#dc2626",
  "#ea580c",
  "#16a34a",
  "#2563eb",
  "#7c3aed",
  "#0d9488",
  "#111827",
];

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
  const { prefs, t, locale, setLang, setTheme, update } = usePrefs();

  // Let the native browser Back pop back up to the inbox (this just clears any
  // stale Back-guard the screen we came from left armed — see useScreenBack).
  useScreenBack();

  const [name, setName] = useState(displayName ?? "");
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  // While the sync breaker is backing off (often a provider throttle), soft-gate the
  // HEAVY "reset sync" — it drops cursors + re-pulls everything, the worst thing to do
  // into a throttle. Reading/writing/cached browsing stay fully available.
  const syncHealth = useSyncHealth();
  // Opens the log-out dialog (log out only vs. erase everything from the server).
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [wipeOpen, setWipeOpen] = useState(false);

  const shownName = displayNameFor(displayName, email);
  const statusColor = STATUS_COLOR[status] ?? STATUS_COLOR.error;

  function when(ms: number | null): string {
    if (!ms) return t("common.none");
    return formatDateTime(ms, locale);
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

  // Escape hatch for a wedged sync (cursors advanced but the list looks empty): drop
  // the cursors + force a clean full re-pull, keeping cached mail. See api.reconnect.
  async function reconnectNow() {
    setReconnecting(true);
    setSyncNote(null);
    try {
      await api.reconnect();
      setSyncNote(t("settings.sync.reconnectDone"));
    } catch {
      setSyncNote(t("chats.syncFailed"));
    } finally {
      setReconnecting(false);
    }
  }

  function addSignature() {
    const id =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `sig-${Date.now()}`;
    update({
      signatures: [...prefs.signatures, { id, name: "", body: "" }],
      activeSignatureId: prefs.activeSignatureId ?? id,
    });
  }
  // Which signature is open for editing — one at a time, because the editor
  // is a page-sized surface and two of them side by side is a form, not a
  // choice.
  const [editingSig, setEditingSig] = useState<string | null>(null);

  function updateSignature(id: string, patch: Partial<SignatureItem>) {
    update({ signatures: prefs.signatures.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  }
  function deleteSignature(id: string) {
    const remaining = prefs.signatures.filter((s) => s.id !== id);
    update({
      signatures: remaining,
      activeSignatureId:
        prefs.activeSignatureId === id ? remaining[0]?.id ?? null : prefs.activeSignatureId,
    });
  }

  return (
    <div className="app-screen mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      <Header back backHref="/chats" title={t("settings.title")} subtitle={t("settings.subtitle")} />

      <div className="scroll-area flex-1 overflow-y-auto pb-8">
        {/* Profile card */}
        <div className="flex items-center gap-3 px-4 py-5" style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}>
          <Avatar name={shownName} color={avatarColor(email)} email={email} size={60} />
          <div className="min-w-0">
            <div className="truncate text-[1.125rem] font-bold">{shownName}</div>
            <div className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="ltr">{email}</div>
          </div>
        </div>

        {/* Account */}
        <Section icon={<User className="h-4 w-4" />} title={t("settings.section.account")}>
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <label className="mb-1 block text-[0.75rem] font-medium" style={{ color: "var(--muted)" }}>
              {t("settings.account.displayName")}
            </label>
            {/* Wraps for the same reason the info rows do: at a large system
                font the field and its Save button together are wider than the
                screen, and a rigid row pushed the button off the edge. */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("settings.account.displayNamePlaceholder")}
                dir="auto"
                className="h-10 min-w-0 flex-1 basis-40 rounded-lg px-3 text-sm outline-none"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
              />
              <button
                onClick={saveName}
                disabled={savingName || name.trim() === (displayName ?? "").trim()}
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--accent)" }}
              >
                {savingName ? <Loader2 className="h-4 w-4 animate-spin" /> : nameSaved ? <Check className="h-4 w-4" /> : null}
                {nameSaved ? t("common.saved") : t("common.save")}
              </button>
            </div>
            <p className="mt-1 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              {t("settings.account.displayNameHint")}
            </p>
          </div>
          <InfoRow icon={<Mail className="h-4 w-4" />} label={t("settings.account.email")} value={<span dir="ltr">{email}</span>} />
          {/* WEB ONLY. "Approved" describes the hosted service's approval gate,
              and in the app that gate does not exist: REQUIRE_APPROVAL is off,
              there is no administrator and /admin is unreachable. The row could
              therefore only ever show one value — a label that answers a
              question nobody asked, about a mechanism that was left behind. */}
          {!isNativeShell() && (
            <InfoRow
              icon={<ShieldCheck className="h-4 w-4" />}
              label={t("settings.account.status")}
              value={
                <span className="rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold" style={{ background: statusColor.bg, color: statusColor.color }}>
                  {t(STATUS_KEY[status] ?? "admin.status.error")}
                </span>
              }
            />
          )}
          <InfoRow icon={<Database className="h-4 w-4" />} label={t("settings.account.connection")} value={<span dir="ltr">{imapHost}:{imapPort}</span>} />
          <InfoRow icon={<RefreshCw className="h-4 w-4" />} label={t("settings.account.lastSync")} value={when(lastSyncAt)} last />
        </Section>

        {/* Appearance */}
        <Section icon={<Palette className="h-4 w-4" />} title={t("settings.section.appearance")}>
          {/* Everything in this section belongs to the DEVICE, not the mailbox
              (see DEVICE_PREF_KEYS). Worth saying out loud: a setting that does
              not follow you to your other phone is a surprise unless the screen
              that offers it says so. */}
          <div
            className="px-4 py-2.5 text-[0.75rem] leading-relaxed"
            style={{ color: "var(--muted)", borderBottom: "1px solid var(--border)" }}
          >
            {t("settings.appearance.deviceNote")}
          </div>
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.theme")}</div>
            <div className="flex flex-wrap gap-2">
              {THEMES.map((th) => {
                const selected = prefs.theme === th.key;
                return (
                  <button
                    key={th.key}
                    onClick={() => setTheme(th.key as ThemeKey)}
                    aria-pressed={selected}
                    className="flex items-center gap-2 rounded-full py-1.5 pe-3 ps-1.5 text-[0.8125rem]"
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
          {/* Chat wallpaper — each swatch previews the real pattern (data-wallpaper
              on the swatch drives the same CSS the chat canvas uses). */}
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.wallpaper")}</div>
            <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1" style={{ scrollbarWidth: "none" }}>
              {WALLPAPERS.map((w) => {
                const selected = prefs.chatWallpaper === w.key;
                return (
                  <button
                    key={w.key}
                    onClick={() => update({ chatWallpaper: w.key as WallpaperKey })}
                    aria-pressed={selected}
                    className="flex shrink-0 snap-start flex-col items-center gap-1.5"
                  >
                    <span
                      data-wallpaper={w.key}
                      className="chat-wallpaper relative h-28 w-20 overflow-hidden rounded-xl"
                      style={{ backgroundColor: "var(--chat-bg)", border: `2px solid ${selected ? "var(--accent)" : "var(--border)"}` }}
                      aria-hidden
                    >
                      {selected && (
                        <span
                          className="absolute end-1 top-1 flex h-5 w-5 items-center justify-center rounded-full"
                          style={{ background: "var(--accent)" }}
                        >
                          <Check className="h-3.5 w-3.5" style={{ color: "var(--accent-fg, #fff)" }} />
                        </span>
                      )}
                    </span>
                    <span className="text-[0.75rem]" style={{ color: selected ? "var(--accent)" : "var(--muted)" }}>
                      {t(`wallpaper.${w.key}`)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center gap-2 text-[0.8125rem] font-medium">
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
                    className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.8125rem]"
                    style={{ border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`, background: selected ? "var(--chat-panel)" : "transparent" }}
                  >
                    {LANG_FLAG[l] ? (
                      <Flag code={LANG_FLAG[l]!} className="h-[14px] w-5" />
                    ) : (
                      <Globe className="h-4 w-4" style={{ color: "var(--muted)" }} />
                    )}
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
          {/* The section is titled "Sync & notifications" and said nothing
              whatever about notifications — so the fifteen-minute path, which is
              a platform limit and not a fault, read as the app being broken.
              Stating it is also the only honest alternative to implying
              "always instant", which Android does not let anyone promise. */}
          <div
            className="px-4 py-2.5 text-[0.75rem] leading-relaxed"
            style={{ color: "var(--muted)", borderBottom: "1px solid var(--border)" }}
          >
            {t("settings.sync.deliveryHint")}
          </div>
          {/* Same device-scope note as Appearance: the cadence below, and
              Enter-to-send, belong to this phone and do not travel with the
              mailbox. A user who read the note on one screen would otherwise
              reasonably infer that everything ELSE follows the account. */}
          <div
            className="px-4 py-2.5 text-[0.75rem] leading-relaxed"
            style={{ color: "var(--muted)", borderBottom: "1px solid var(--border)" }}
          >
            {t("settings.appearance.deviceNote")}
          </div>
          <ToggleRow
            label={t("settings.sync.auto")}
            hint={t("settings.sync.autoHint")}
            on={prefs.autoSync}
            onChange={(v) => update({ autoSync: v })}
          />
          <div className="px-4 py-3" style={{ opacity: prefs.autoSync ? 1 : 0.5 }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.sync.interval")}</div>
            {!prefs.autoSync && (
              <p className="mb-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {t("settings.sync.intervalDisabled")}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {SYNC_INTERVALS.map((sec) => {
                const selected = prefs.syncIntervalSec === sec;
                return (
                  <button
                    key={sec}
                    disabled={!prefs.autoSync}
                    onClick={() => update({ syncIntervalSec: sec as SyncInterval })}
                    aria-pressed={selected}
                    className="rounded-full px-3 py-1.5 text-[0.8125rem]"
                    style={{ border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`, background: selected ? "var(--accent)" : "transparent", color: selected ? "#fff" : "var(--fg)" }}
                  >
                    {t(`settings.sync.int.${sec}`)}
                  </button>
                );
              })}
            </div>
          </div>
          <ToggleRow
            label={t("settings.sync.burst")}
            hint={t("settings.sync.burstHint")}
            on={prefs.syncBurst}
            onChange={(v) => update({ syncBurst: v })}
          />
        </Section>

        {/* Chats & composing */}
        <Section icon={<MessageSquare className="h-4 w-4" />} title={t("settings.section.chats")}>
          <ToggleRow
            label={t("settings.chats.enterToSend")}
            hint={t(isNativeShell() ? "settings.chats.enterToSendHintNative" : "settings.chats.enterToSendHint")}
            on={prefs.enterToSend}
            onChange={(v) => update({ enterToSend: v })}
          />
          <ToggleRow
            label={t("settings.chats.loadImages")}
            hint={t("settings.chats.loadImagesHint")}
            on={prefs.loadRemoteImages}
            onChange={(v) => update({ loadRemoteImages: v })}
          />
          <ToggleRow
            label={t("settings.chats.readReceipts")}
            hint={t("settings.chats.readReceiptsHint")}
            on={prefs.readReceipts}
            onChange={(v) => update({ readReceipts: v })}
          />
          <ToggleRow
            label={t("settings.chats.undoSend")}
            hint={t("settings.chats.undoSendHint")}
            on={prefs.undoSend}
            onChange={(v) => update({ undoSend: v })}
          />
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div
              className="mb-2 text-[0.8125rem] font-medium"
              style={{ opacity: prefs.undoSend ? 1 : 0.5 }}
            >
              {t("settings.chats.undoSendWindow")}
            </div>
            <div className="flex flex-wrap gap-2">
              {UNDO_SECONDS.map((sec) => {
                const selected = prefs.undoSendSeconds === sec;
                return (
                  <button
                    key={sec}
                    disabled={!prefs.undoSend}
                    onClick={() => update({ undoSendSeconds: sec as UndoSeconds })}
                    aria-pressed={selected}
                    className="rounded-full px-3 py-1.5 text-[0.8125rem] disabled:opacity-50"
                    style={{
                      border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                      background: selected ? "var(--accent)" : "transparent",
                      color: selected ? "#fff" : "var(--fg)",
                    }}
                  >
                    {t("settings.chats.undoSendSec", { n: sec })}
                  </button>
                );
              })}
            </div>
          </div>
        </Section>

        {/* Text & signatures */}
        <Section icon={<Type className="h-4 w-4" />} title={t("settings.section.compose")}>
          {/* Default font */}
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.compose.font")}</div>
            <div className="flex flex-wrap gap-2">
              {COMPOSE_FONTS.map((f) => {
                const selected = prefs.composeFont === f;
                return (
                  <button
                    key={f}
                    onClick={() => update({ composeFont: f })}
                    aria-pressed={selected}
                    className="rounded-full px-3 py-1.5 text-[0.8125rem]"
                    style={{
                      border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                      background: selected ? "var(--accent)" : "transparent",
                      color: selected ? "#fff" : "var(--fg)",
                      fontFamily: fontFamilyFor(f) || undefined,
                    }}
                  >
                    {t(`settings.compose.font.${f}`)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default size */}
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.compose.size")}</div>
            <div className="flex flex-wrap gap-2">
              {COMPOSE_SIZES.map((sz) => {
                const selected = prefs.composeSize === sz;
                return (
                  <button
                    key={sz}
                    onClick={() => update({ composeSize: sz as ComposeSize })}
                    aria-pressed={selected}
                    className="rounded-full px-3 py-1.5 text-[0.8125rem]"
                    style={{
                      border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                      background: selected ? "var(--accent)" : "transparent",
                      color: selected ? "#fff" : "var(--fg)",
                    }}
                  >
                    {sz === 0 ? t("settings.compose.sizeDefault") : sz}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default color + live preview */}
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <div className="mb-2 text-[0.8125rem] font-medium">{t("settings.compose.color")}</div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => update({ composeColor: "" })}
                aria-pressed={prefs.composeColor === ""}
                className="rounded-full px-3 py-1.5 text-[0.8125rem]"
                style={{
                  border: `1px solid ${prefs.composeColor === "" ? "var(--accent)" : "var(--border)"}`,
                  background: prefs.composeColor === "" ? "var(--accent)" : "transparent",
                  color: prefs.composeColor === "" ? "#fff" : "var(--fg)",
                }}
              >
                {t("settings.compose.colorDefault")}
              </button>
              {COMPOSE_PRESET_COLORS.map((c) => {
                const selected = prefs.composeColor.toLowerCase() === c.toLowerCase();
                return (
                  <button
                    key={c}
                    onClick={() => update({ composeColor: c })}
                    aria-label={c}
                    className="h-7 w-7 rounded-full"
                    style={{
                      background: c,
                      outline: selected ? "2px solid var(--accent)" : "none",
                      outlineOffset: "2px",
                    }}
                  />
                );
              })}
            </div>
            <p
              className="mt-2"
              dir="auto"
              style={{
                fontFamily: fontFamilyFor(prefs.composeFont) || undefined,
                fontSize: prefs.composeSize ? `${prefs.composeSize}px` : "15px",
                color: prefs.composeColor || "var(--muted)",
              }}
            >
              {t("settings.compose.preview")}
            </p>
          </div>

          {/* Signatures list */}
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[0.8125rem] font-medium">{t("settings.sig.list")}</div>
              <button
                onClick={addSignature}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[0.75rem] font-medium"
                style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
              >
                <Plus className="h-3.5 w-3.5" /> {t("settings.sig.add")}
              </button>
            </div>
            {prefs.signatures.length === 0 ? (
              <p className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {t("settings.sig.empty")}
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {prefs.signatures.map((sig) => {
                  const active = prefs.activeSignatureId === sig.id;
                  return (
                    <li
                      key={sig.id}
                      className="rounded-lg p-2.5"
                      style={{
                        border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                        background: "var(--chat-bg)",
                      }}
                    >
                      <div className="mb-1.5 flex items-center gap-2">
                        <button
                          onClick={() => update({ activeSignatureId: sig.id })}
                          aria-pressed={active}
                          className="flex shrink-0 items-center gap-1.5 text-[0.75rem] font-medium"
                          style={{ color: active ? "var(--accent)" : "var(--muted)" }}
                        >
                          <span
                            className="flex h-4 w-4 items-center justify-center rounded-full"
                            style={{ border: `1px solid ${active ? "var(--accent)" : "var(--border)"}` }}
                          >
                            {active && (
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ background: "var(--accent)" }}
                              />
                            )}
                          </span>
                          {t("settings.sig.active")}
                        </button>
                        <input
                          value={sig.name}
                          onChange={(e) => updateSignature(sig.id, { name: e.target.value.slice(0, 80) })}
                          placeholder={t("settings.sig.namePlaceholder")}
                          dir="auto"
                          className="min-w-0 flex-1 rounded px-2 py-1 text-[0.75rem] outline-none"
                          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
                        />
                        <button onClick={() => deleteSignature(sig.id)} aria-label={t("common.delete")}>
                          <Trash2 className="h-4 w-4" style={{ color: "#ef4444" }} />
                        </button>
                      </div>
                      {/* A signature is rich now, and it is edited in the same
                          surface a message is — one editor in the app, so what
                          you see here is what the recipient gets. Shown as it
                          will look until you open it; the raw markup is never
                          put in front of anyone. */}
                      {editingSig === sig.id ? (
                        <ExpandedComposer
                          initialHtml={signatureBodyHtml(sig.body)}
                          onSync={(html) => updateSignature(sig.id, { body: html.slice(0, 4000) })}
                          onClose={() => setEditingSig(null)}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => setEditingSig(sig.id)}
                          className="w-full rounded px-2 py-1.5 text-start text-sm"
                          style={{
                            background: "var(--chat-panel)",
                            border: "1px solid var(--border)",
                            minHeight: "3.5rem",
                          }}
                        >
                          {sig.body.trim() ? (
                            <span
                              className="email-html block"
                              dir="auto"
                              // The signature's own markup, through the same
                              // sanitizer every incoming mail passes — it is
                              // the person's own text, but the rule that
                              // nothing unsanitized is ever rendered has no
                              // exceptions.
                              dangerouslySetInnerHTML={{
                                __html: sanitizeEmailHtml(signatureBodyHtml(sig.body)),
                              }}
                            />
                          ) : (
                            <span style={{ color: "var(--muted)" }}>
                              {t("settings.sig.bodyPlaceholder")}
                            </span>
                          )}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Section>

        {/* Privacy — leads with the user's own data-transparency view. */}
        <Section icon={<ShieldCheck className="h-4 w-4" />} title={t("settings.section.privacy")}>
          <Link
            href="/settings/data"
            className="flex items-center gap-3 px-4 py-3 active:bg-black/5"
          >
            <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <div className="min-w-0 flex-1">
              <div className="text-[0.875rem] font-medium">{t("mydata.open")}</div>
              <div className="mt-0.5 text-[0.6875rem]" style={{ color: "var(--muted)" }}>{t(isNativeShell() ? "mydata.openHintNative" : "mydata.openHint")}</div>
            </div>
            <ChevronLeft className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          </Link>
        </Section>

        {/* Data & storage */}
        <Section icon={<Database className="h-4 w-4" />} title={t("settings.section.data")}>
          <div className="px-4 py-3">
            <p className="mb-3 text-[0.75rem]" style={{ color: "var(--muted)" }}>{t("settings.data.hint")}</p>
            <button
              onClick={syncNow}
              disabled={syncing}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
              style={{ border: "1px solid var(--border)" }}
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {t("settings.data.syncNow")}
            </button>
            {/* Reconnect / reset sync — the escape hatch when chats look stuck/empty:
                drops the cursors and re-pulls everything, keeping cached mail. */}
            <button
              onClick={reconnectNow}
              disabled={reconnecting || syncing || syncHealth.open}
              className="mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
              style={{ border: "1px solid var(--border)" }}
            >
              {reconnecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
              {t("settings.sync.reconnectBtn")}
            </button>
            <p className="mt-2 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              {syncHealth.open ? t("settings.sync.reconnectThrottled") : t("settings.sync.reconnectHint")}
            </p>
            {syncNote && <p className="mt-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>{syncNote}</p>}
          </div>
          {/* "Fresh start": wipe all this account's data (here + on the server) but
              stay signed in — no re-login, no re-approval. */}
          <div className="px-4 py-3" style={{ borderTop: "1px solid var(--border)" }}>
            <button
              onClick={() => setWipeOpen(true)}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"
              style={{ border: "1px solid var(--border)", color: "#ef4444" }}
            >
              <Eraser className="h-4 w-4" />
              {t("wipe.buttonLabel")}
            </button>
            <p className="mt-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
              {t("wipe.buttonDesc")}
            </p>
          </div>
        </Section>

        {/* About */}
        <Section icon={<Info className="h-4 w-4" />} title={t("settings.section.about")}>
          <div className="px-4 py-3">
            <div className="text-[0.9375rem] font-bold">{t("app.name")}</div>
            <p className="mt-0.5 text-[0.75rem]" style={{ color: "var(--muted)" }}>{t("settings.about.tagline")}</p>
            <p className="mt-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
              {t("settings.about.version")} {APP_VERSION}
            </p>
            {/* The app's own link, read live from the browser (domain-agnostic).
                WEB ONLY: in the APK window.location.origin is the in-APK server's
                loopback address, so this would hand the user http://127.0.0.1:48291
                to "copy" — useless, and the one fact about the app we never want to
                put on screen. The web half is the author's own back door, so nobody
                else needs a shareable address either. */}
            {!isNativeShell() && <AppLink />}
          </div>
        </Section>

        {/* Log out */}
        <div className="px-4 py-5">
          <button
            onClick={() => setLogoutOpen(true)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl font-semibold"
            style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "#ef4444" }}
          >
            <LogOut className="h-5 w-5" />
            {t("common.logout")}
          </button>
        </div>
      </div>

      {logoutOpen && (
        <LogoutDialog email={email} onClose={() => setLogoutOpen(false)} />
      )}
      {wipeOpen && <WipeDialog email={email} onClose={() => setWipeOpen(false)} />}
    </div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-3">
      <div className="flex items-center gap-2 px-4 pb-1.5 text-[0.75rem] font-semibold uppercase tracking-wide" style={{ color: "var(--accent)" }}>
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
      {/* WRAPS, and nothing in it refuses to shrink. At a large system font the
          label and the value together are wider than a phone, and a rigid row
          pushed the whole settings panel sideways — icons clipped off the edge,
          a horizontal scrollbar under the screen. The icon keeps its size, the
          text gets min-w-0 so flexbox is allowed to break it, and the value
          drops to its own line rather than forcing the row to grow. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="shrink-0" style={{ color: "var(--muted)" }}>{icon}</span>
        <span className="min-w-0 flex-1 text-[0.875rem]">{label}</span>
        <span className="min-w-0 break-words text-[0.8125rem]" style={{ color: "var(--muted)" }}>{value}</span>
      </div>
      {hint && <p className="mt-1 ps-7 text-[0.6875rem]" style={{ color: "var(--muted)" }}>{hint}</p>}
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
        <div className="text-[0.875rem] font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-[0.6875rem]" style={{ color: "var(--muted)" }}>{hint}</div>}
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
