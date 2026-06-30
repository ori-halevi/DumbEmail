"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LayoutDashboard,
  Users,
  Activity,
  Database,
  Wrench,
  RefreshCw,
  Loader2,
  Check,
  Ban,
  Clock,
  Trash2,
  UserPlus,
  HardDrive,
  ShieldCheck,
  Server,
  ChevronDown,
  Image as ImageIcon,
  AlertTriangle,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Header } from "@/components/Header";
import { useScreenBack } from "@/components/util/useBackClose";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { MessageKey } from "@/lib/i18n";
import { api, type AdminStatus } from "@/lib/client/api";
import { formatNumber, formatBytes, formatDateTime } from "@/lib/client/format";
import { STATUS_COLOR, STATUS_KEY } from "@/lib/client/account-status";
import type { AccountDataDTO, AdminAccountDTO, AdminDataInventoryDTO, AdminOverviewDTO, PreapprovalDTO } from "@/lib/api/dto";
import type { ProviderStatus, ProviderSnapshot, ProviderEvent } from "@/lib/imap/provider-health";
import { AccountDataView } from "@/components/AccountDataView";

type TabId = "overview" | "users" | "activity" | "data" | "maintenance";

const TABS: { id: TabId; labelKey: MessageKey; Icon: LucideIcon }[] = [
  { id: "overview", labelKey: "admin.tab.overview", Icon: LayoutDashboard },
  { id: "users", labelKey: "admin.tab.users", Icon: Users },
  { id: "activity", labelKey: "admin.tab.activity", Icon: Activity },
  { id: "data", labelKey: "admin.tab.data", Icon: Server },
  { id: "maintenance", labelKey: "admin.tab.maintenance", Icon: Wrench },
];

export function AdminScreen({ myEmail }: { myEmail: string }) {
  const { t, locale } = usePrefs();
  const [tab, setTab] = useState<TabId>("overview");
  const [accounts, setAccounts] = useState<AdminAccountDTO[]>([]);
  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [inventory, setInventory] = useState<AdminDataInventoryDTO | null>(null);
  const [health, setHealth] = useState<{
    status: ProviderStatus;
    providers: ProviderSnapshot[];
    events: ProviderEvent[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Let the native browser Back pop back up to the inbox (this just clears any
  // stale Back-guard the screen we came from left armed — see useScreenBack).
  // The lateral tabs aren't a drill-down, so Back leaves the screen, not the tab.
  useScreenBack();

  const when = useCallback(
    (ms: number | null): string => (ms ? formatDateTime(ms, locale) : t("common.none")),
    [locale, t],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const [{ accounts }, { overview }, { inventory }, health] = await Promise.all([
        api.adminAccounts(),
        api.adminStats(),
        api.adminDataInventory(),
        api.adminProviderHealth(),
      ]);
      setAccounts(accounts);
      setOverview(overview);
      setInventory(inventory);
      setHealth(health);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep provider health LIVE (it's the alerting signal) without re-pulling the whole
  // board: a light poll of just the breaker state every 20s. Failures are ignored —
  // the next tick (or a manual refresh) recovers.
  useEffect(() => {
    const id = setInterval(() => {
      api
        .adminProviderHealth()
        .then(setHealth)
        .catch(() => {});
    }, 20_000);
    return () => clearInterval(id);
  }, []);

  const pendingCount = overview?.pending ?? accounts.filter((a) => a.status === "pending").length;
  const ActiveIcon = TABS.find((x) => x.id === tab)?.Icon;

  return (
    <div className="app-screen mx-auto flex max-w-3xl flex-col" style={{ background: "var(--chat-bg)" }}>
      <Header
        back
        backHref="/chats"
        start={<ShieldCheck className="ms-1 h-6 w-6" style={{ color: "var(--accent)" }} />}
        title={t("admin.dashboard")}
        actions={
          <button
            onClick={load}
            className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
            aria-label={t("common.refresh")}
          >
            <RefreshCw className={`h-5 w-5 ${loading ? "animate-spin" : ""}`} />
          </button>
        }
      />

      {/* Tabs */}
      <div
        className="flex gap-1 overflow-x-auto px-2 py-1.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        {TABS.map((x) => {
          const active = tab === x.id;
          return (
            <button
              key={x.id}
              onClick={() => setTab(x.id)}
              aria-pressed={active}
              className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.8125rem] font-medium"
              style={{ background: active ? "var(--accent)" : "transparent", color: active ? "#fff" : "var(--muted)" }}
            >
              <x.Icon className="h-4 w-4" />
              {t(x.labelKey)}
              {x.id === "users" && pendingCount > 0 && (
                <span
                  className="flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[0.625rem] font-bold"
                  style={{ background: active ? "rgba(255,255,255,0.25)" : "#f59e0b", color: "#fff" }}
                >
                  {pendingCount > 99 ? "99+" : pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="scroll-area flex-1 overflow-y-auto px-3 py-4 sm:px-4">
        <h1 className="mb-3 flex items-center gap-2 text-[1.0625rem] font-bold">
          {ActiveIcon && <ActiveIcon className="h-5 w-5" style={{ color: "var(--accent)" }} />}
          {t(TABS.find((x) => x.id === tab)!.labelKey)}
        </h1>

        {error && (
          <div className="mb-3 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
            {error}
          </div>
        )}

        {/* Live provider-health alert — visible on every tab so an admin notices a
            throttle/back-off without hunting for it. Tap → the Activity detail card. */}
        {health && health.status !== "healthy" && tab !== "activity" && (
          <button
            onClick={() => setTab("activity")}
            className="mb-3 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm font-medium"
            style={
              health.status === "throttled"
                ? { background: "#fee2e2", color: "#b91c1c" }
                : { background: "#fef3c7", color: "#92400e" }
            }
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="flex-1">
              {health.status === "throttled"
                ? t("admin.health.alertThrottled")
                : t("admin.health.alertWarning")}
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 -rotate-90 rtl:rotate-90" />
          </button>
        )}

        {loading ? (
          <div className="flex justify-center py-12" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : (
          <>
            {tab === "overview" && (
              <OverviewSection overview={overview} pendingCount={pendingCount} onReviewUsers={() => setTab("users")} />
            )}
            {tab === "users" && <UsersSection accounts={accounts} myEmail={myEmail} onChanged={load} when={when} />}
            {tab === "activity" && (
              <>
                <ProviderHealthCard health={health} when={when} />
                <ActivitySection accounts={accounts} when={when} onRefresh={load} />
              </>
            )}
            {tab === "data" && <DataSection inventory={inventory} accounts={accounts} when={when} />}
            {tab === "maintenance" && <MaintenanceSection accounts={accounts} onChanged={load} />}
          </>
        )}
      </div>
    </div>
  );
}

// ── Overview ────────────────────────────────────────────────────────────────

function OverviewSection({
  overview,
  pendingCount,
  onReviewUsers,
}: {
  overview: AdminOverviewDTO | null;
  pendingCount: number;
  onReviewUsers: () => void;
}) {
  const { t } = usePrefs();
  if (!overview) return null;
  const cards: { label: string; value: string; accent?: string; icon: LucideIcon }[] = [
    { label: t("admin.ov.users"), value: String(overview.totalUsers), icon: Users },
    { label: t("admin.ov.pending"), value: String(overview.pending), accent: overview.pending > 0 ? "#b45309" : undefined, icon: Clock },
    { label: t("admin.ov.active"), value: String(overview.active), accent: "#15803d", icon: Check },
    { label: t("admin.ov.suspended"), value: String(overview.suspended), accent: overview.suspended > 0 ? "#b91c1c" : undefined, icon: Ban },
    { label: t("admin.ov.avatars"), value: `${formatNumber(overview.avatarCount)} · ${formatBytes(overview.avatarBytes)}`, icon: ImageIcon },
    { label: t("admin.ov.dbSize"), value: formatBytes(overview.dbBytes), icon: HardDrive },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex items-center gap-3 rounded-xl px-4 py-3"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        <Clock className="h-5 w-5 shrink-0" style={{ color: pendingCount > 0 ? "#b45309" : "var(--muted)" }} />
        <p className="flex-1 text-sm">
          {pendingCount > 0 ? t("admin.ov.pendingCta", { count: pendingCount }) : t("admin.ov.allClear")}
        </p>
        {pendingCount > 0 && (
          <button
            onClick={onReviewUsers}
            className="shrink-0 rounded-lg px-3 py-1.5 text-[0.8125rem] font-semibold text-white"
            style={{ background: "var(--accent)" }}
          >
            {t("admin.ov.reviewUsers")}
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
            <div className="flex items-center gap-1.5 text-[0.6875rem] font-medium" style={{ color: "var(--muted)" }}>
              <c.icon className="h-3.5 w-3.5" />
              {c.label}
            </div>
            <div className="mt-1 text-[1.25rem] font-bold" style={{ color: c.accent ?? "var(--fg)" }}>
              {c.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Users ───────────────────────────────────────────────────────────────────

function UsersSection({
  accounts,
  myEmail,
  onChanged,
  when,
}: {
  accounts: AdminAccountDTO[];
  myEmail: string;
  onChanged: () => void;
  when: (ms: number | null) => string;
}) {
  const { t } = usePrefs();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>, id: string) {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("admin.updateFailed"));
    } finally {
      setBusyId(null);
    }
  }

  function setStatus(id: string, status: AdminStatus) {
    return act(() => api.adminSetStatus(id, status), id);
  }
  function remove(a: AdminAccountDTO) {
    if (!window.confirm(t("admin.users.deleteConfirm", { email: a.email }))) return;
    return act(() => api.adminDeleteAccount(a.id), a.id);
  }

  // Approve everyone awaiting approval in one go — one click instead of N on an
  // instance with a wave of signups. Sequential (the relay is one IMAP op/request
  // anyway) and reloads once at the end. Uses the shared "bulk" busy key.
  const pending = accounts.filter((a) => a.status === "pending");
  async function approveAllPending() {
    if (!window.confirm(t("admin.approveAllConfirm", { count: pending.length }))) return;
    setBusyId("bulk");
    setError(null);
    try {
      for (const a of pending) await api.adminSetStatus(a.id, "active");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("admin.updateFailed"));
      onChanged(); // some may have gone through — resync the board to the truth
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.gateHint")}</p>
      {error && (
        <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>{error}</div>
      )}
      {pending.length >= 2 && (
        <button
          onClick={approveAllPending}
          disabled={busyId !== null}
          className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50"
          style={{ background: "#dcfce7", color: "#15803d" }}
        >
          {busyId === "bulk" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          {t("admin.approveAll", { count: pending.length })}
        </button>
      )}
      <PreapprovalCard when={when} />
      {accounts.length === 0 ? (
        <p className="py-10 text-center text-sm" style={{ color: "var(--muted)" }}>{t("admin.empty")}</p>
      ) : (
      <ul className="flex flex-col gap-2">
        {accounts.map((a) => {
          const color = STATUS_COLOR[a.status] ?? STATUS_COLOR.error;
          const isMe = a.email.toLowerCase() === myEmail.toLowerCase();
          // Also locked while a bulk approve runs, so a row tap can't race it.
          const busy = busyId === a.id || busyId === "bulk";
          return (
            <li key={a.id} className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium" dir="ltr">{a.email}</span>
                    {isMe && <span className="text-xs" style={{ color: "var(--muted)" }}>{t("common.you")}</span>}
                  </div>
                  <div className="mt-0.5 text-xs" style={{ color: "var(--muted)" }}>
                    {t("admin.meta", { created: when(a.createdAt) })}
                  </div>
                </div>
                <span className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium" style={{ background: color.bg, color: color.color }}>
                  {t(STATUS_KEY[a.status] ?? "admin.status.error")}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {busy && <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--muted)" }} />}
                {a.status !== "active" && (
                  <ActionButton onClick={() => setStatus(a.id, "active")} disabled={busy} icon={<Check className="h-4 w-4" />} label={t("admin.approve")} fg="#15803d" bg="#dcfce7" />
                )}
                {a.status === "active" && !isMe && (
                  <ActionButton onClick={() => setStatus(a.id, "suspended")} disabled={busy} icon={<Ban className="h-4 w-4" />} label={t("admin.suspend")} fg="#b91c1c" bg="#fee2e2" />
                )}
                {a.status === "suspended" && (
                  <ActionButton onClick={() => setStatus(a.id, "pending")} disabled={busy} icon={<Clock className="h-4 w-4" />} label={t("admin.toPending")} fg="#b45309" bg="#fef3c7" />
                )}
                {!isMe && (
                  <ActionButton onClick={() => remove(a)} disabled={busy} icon={<Trash2 className="h-4 w-4" />} label={t("admin.users.delete")} fg="#b91c1c" bg="transparent" border />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      )}
    </div>
  );
}

// Pre-approve an email before the person has ever signed up: the login route
// admits a matching first login as 'active' (skipping the pending gate) and spends
// the entry. Self-contained — fetches/mutates its own list so the parent board
// stays untouched.
function PreapprovalCard({ when }: { when: (ms: number | null) => string }) {
  const { t } = usePrefs();
  const [preapps, setPreapps] = useState<PreapprovalDTO[]>([]);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const { preapprovals } = await api.adminPreapprovals();
      setPreapps(preapprovals);
    } catch {
      /* leave the current list; a later action retries */
    }
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { preapprovals } = await api.adminAddPreapproval(value);
      setPreapps(preapprovals);
      setEmail("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("admin.updateFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function drop(target: string) {
    setBusy(true);
    setError(null);
    try {
      const { preapprovals } = await api.adminRemovePreapproval(target);
      setPreapps(preapprovals);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("admin.updateFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
      <div className="flex items-center gap-2">
        <UserPlus className="h-4 w-4" style={{ color: "var(--accent)" }} />
        <span className="text-sm font-medium">{t("admin.preapprove.title")}</span>
      </div>
      <p className="mt-1 text-xs" style={{ color: "var(--muted)" }}>{t("admin.preapprove.hint")}</p>
      {/* Stacks on a phone (full-width field then full-width button), inlines from
          sm up — a side-by-side row squeezes the email field too narrow on mobile. */}
      <form onSubmit={add} className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="email"
          inputMode="email"
          dir="ltr"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("admin.preapprove.placeholder")}
          className="h-10 w-full rounded-lg px-3 text-sm outline-none sm:h-9 sm:flex-1"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />
        <button
          type="submit"
          disabled={busy || !email.trim()}
          className="flex h-10 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium disabled:opacity-40 sm:h-9 sm:w-auto"
          style={{ background: "#dcfce7", color: "#15803d" }}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          {t("admin.preapprove.add")}
        </button>
      </form>
      {error && (
        <div className="mt-2 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>{error}</div>
      )}
      {preapps.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {preapps.map((p) => (
            <li key={p.email} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5" style={{ background: "var(--chat-bg)" }}>
              {/* Email + date stacked so a long datetime never crowds the address
                  off-screen on a narrow phone. */}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm" dir="ltr">{p.email}</div>
                <div className="text-[0.7rem]" style={{ color: "var(--muted)" }}>{when(p.createdAt)}</div>
              </div>
              <button
                type="button"
                onClick={() => drop(p.email)}
                disabled={busy}
                aria-label={t("admin.preapprove.remove")}
                className="shrink-0 p-1 disabled:opacity-40"
                style={{ color: "#b91c1c" }}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Activity (sync board) ────────────────────────────────────────────────────
//
// The server persists ZERO per-event history in zero-state — the only durable
// usage signal is each account's single `last_sync_at` stamp. So this board is
// built entirely from that one column (already on AdminAccountDTO): no new data
// is collected and no new endpoint is needed. It answers "who is actually using
// the app, and when did they last sync" over a rolling 24-hour window.

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const LIVE_MS = 15 * 60 * 1000; // "active now" threshold

type SyncedAccount = AdminAccountDTO & { lastSyncAt: number };

const AVATAR_COLORS = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2"];
function avatarColor(email: string): string {
  let h = 0;
  for (let i = 0; i < email.length; i++) h = (h * 31 + email.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function avatarInitial(email: string): string {
  const c = email.trim()[0];
  return c ? c.toUpperCase() : "?";
}

// A clock that ticks every minute so relative times stay fresh without churn.
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function relParts(ms: number, now: number): { key: MessageKey; count?: number } {
  const d = Math.max(0, now - ms);
  if (d < 60_000) return { key: "admin.act.justNow" };
  if (d < 3_600_000) return { key: "admin.act.minutesAgo", count: Math.floor(d / 60_000) };
  if (d < DAY_MS) return { key: "admin.act.hoursAgo", count: Math.floor(d / 3_600_000) };
  return { key: "admin.act.daysAgo", count: Math.floor(d / DAY_MS) };
}

// Live outbound-IMAP provider health: the circuit-breaker state per provider plus a
// short feed of recent slow/failed connects + breaker trips. The operational view of
// "is a provider throttling our server's IP right now". All in-memory on the server.
function ProviderHealthCard({
  health,
  when,
}: {
  health: { status: ProviderStatus; providers: ProviderSnapshot[]; events: ProviderEvent[] } | null;
  when: (ms: number | null) => string;
}) {
  const { t } = usePrefs();
  const tone: Record<ProviderStatus, { bg: string; fg: string; label: string }> = {
    healthy: { bg: "#dcfce7", fg: "#166534", label: t("admin.health.healthy") },
    warning: { bg: "#fef3c7", fg: "#92400e", label: t("admin.health.warning") },
    throttled: { bg: "#fee2e2", fg: "#b91c1c", label: t("admin.health.throttled") },
  };

  return (
    <div className="mb-4 rounded-xl" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
      <div className="flex items-center gap-2 px-3 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
        <Zap className="h-4 w-4" style={{ color: "var(--accent)" }} />
        <span className="text-[0.9375rem] font-semibold">{t("admin.health.title")}</span>
        {health && (
          <span
            className="ms-auto rounded-full px-2 py-0.5 text-[0.6875rem] font-bold"
            style={{ background: tone[health.status].bg, color: tone[health.status].fg }}
          >
            {tone[health.status].label}
          </span>
        )}
      </div>

      <p className="px-3 pt-2 text-[0.6875rem] leading-relaxed" style={{ color: "var(--muted)" }}>
        {t("admin.health.hint")}
      </p>

      {!health || health.providers.length === 0 ? (
        <p className="px-3 py-3 text-[0.8125rem]" style={{ color: "var(--muted)" }}>
          {t("admin.health.none")}
        </p>
      ) : (
        <div className="px-3 py-2">
          {health.providers.map((p) => (
            <div
              key={p.host}
              className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5"
              style={{ borderTop: "1px solid var(--border)" }}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: tone[p.status].fg }}
                aria-hidden
              />
              <span className="font-mono text-[0.8125rem]" dir="ltr">
                {p.host}
              </span>
              {p.status === "throttled" && (
                <span className="text-[0.75rem] font-medium" style={{ color: tone.throttled.fg }}>
                  {t("admin.health.cooldown", { sec: Math.ceil(p.cooldownRemainingMs / 1000) })}
                </span>
              )}
              <span className="ms-auto text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {t("admin.health.lastConnect", { ms: p.lastConnectMs })} · {t("admin.health.slowRatio", {
                  slow: p.slowConnects,
                  total: p.totalConnects,
                })}
              </span>
            </div>
          ))}
        </div>
      )}

      {health && health.events.length > 0 && (
        <div className="px-3 pb-3">
          <div className="mb-1 mt-1 text-[0.6875rem] font-semibold" style={{ color: "var(--muted)" }}>
            {t("admin.health.recentEvents")}
          </div>
          <div className="space-y-0.5">
            {[...health.events]
              .reverse()
              .slice(0, 12)
              .map((e, i) => (
                <div key={i} className="flex items-center gap-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
                  <span
                    className="shrink-0 rounded px-1 text-[0.625rem] font-bold"
                    style={
                      e.kind === "trip"
                        ? { background: "#fee2e2", color: "#b91c1c" }
                        : e.kind === "fail"
                          ? { background: "#fee2e2", color: "#b91c1c" }
                          : { background: "#fef3c7", color: "#92400e" }
                    }
                  >
                    {t(`admin.health.evt.${e.kind}` as MessageKey)}
                  </span>
                  <span className="font-mono" dir="ltr">
                    {e.ms}ms
                  </span>
                  <span className="ms-auto">{when(e.ts)}</span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ActivitySection({
  accounts,
  when,
  onRefresh,
}: {
  accounts: AdminAccountDTO[];
  when: (ms: number | null) => string;
  onRefresh: () => Promise<void>;
}) {
  const { t } = usePrefs();
  const now = useNow(60_000);
  const [showSignups, setShowSignups] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  const { recent, earlier, never, active7d } = useMemo(() => {
    const synced = accounts.filter((a): a is SyncedAccount => a.lastSyncAt != null);
    synced.sort((a, b) => b.lastSyncAt - a.lastSyncAt);
    return {
      recent: synced.filter((a) => now - a.lastSyncAt <= DAY_MS),
      earlier: synced.filter((a) => now - a.lastSyncAt > DAY_MS),
      never: accounts.filter((a) => a.lastSyncAt == null),
      active7d: synced.filter((a) => now - a.lastSyncAt <= WEEK_MS).length,
    };
  }, [accounts, now]);

  const signups = useMemo(() => [...accounts].sort((a, b) => b.createdAt - a.createdAt), [accounts]);

  if (accounts.length === 0)
    return <p className="py-10 text-center text-sm" style={{ color: "var(--muted)" }}>{t("admin.act.empty")}</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-2">
        <p className="flex-1 text-sm" style={{ color: "var(--muted)" }}>{t("admin.act.boardIntro")}</p>
        <button
          onClick={refresh}
          disabled={refreshing}
          aria-label={t("common.refresh")}
          className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.75rem] font-semibold disabled:opacity-60"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "var(--accent)" }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          {t("common.refresh")}
        </button>
      </div>

      {/* At-a-glance counters */}
      <div className="grid grid-cols-3 gap-2.5">
        <StatChip value={recent.length} label={t("admin.act.active24")} accent="#15803d" />
        <StatChip value={active7d} label={t("admin.act.active7d")} accent="var(--accent)" />
        <StatChip value={never.length} label={t("admin.act.neverSynced")} accent={never.length ? "#b45309" : undefined} />
      </div>

      {/* 24-hour timeline track (one dot per account that synced in the window) */}
      <SyncTimeline users={recent} now={now} />

      {/* Recent activity feed */}
      <section>
        <SectionLabel Icon={Activity} text={t("admin.act.recent")} count={recent.length} />
        {recent.length === 0 ? (
          <p className="py-6 text-center text-[0.8125rem]" style={{ color: "var(--muted)" }}>{t("admin.act.noRecent")}</p>
        ) : (
          <ul className="flex flex-col">
            {recent.map((a) => (
              <SyncRow key={a.id} account={a} now={now} when={when} />
            ))}
          </ul>
        )}
      </section>

      {/* Synced, but more than 24h ago */}
      {earlier.length > 0 && (
        <section>
          <SectionLabel Icon={Clock} text={t("admin.act.earlier")} count={earlier.length} />
          <ul className="flex flex-col">
            {earlier.map((a) => (
              <SyncRow key={a.id} account={a} now={now} when={when} dim />
            ))}
          </ul>
        </section>
      )}

      {/* Never synced */}
      {never.length > 0 && (
        <section>
          <SectionLabel Icon={Ban} text={t("admin.act.neverSynced")} count={never.length} />
          <ul className="flex flex-col">
            {never.map((a) => (
              <li
                key={a.id}
                className="flex items-center gap-3 py-2.5"
                style={{ borderBottom: "1px solid var(--border)" }}
              >
                <Avatar email={a.email} muted />
                <span className="min-w-0 flex-1 truncate text-[0.875rem]" dir="ltr" style={{ color: "var(--muted)" }}>
                  {a.email}
                </span>
                <span className="shrink-0 text-[0.75rem]" style={{ color: "var(--muted)" }}>—</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Sign-ups (creation timeline), kept as a collapsible secondary view */}
      <div className="overflow-hidden rounded-xl" style={{ border: "1px solid var(--border)" }}>
        <button
          onClick={() => setShowSignups((s) => !s)}
          aria-expanded={showSignups}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-start"
        >
          <UserPlus className="h-4 w-4" style={{ color: "var(--muted)" }} />
          <span className="flex-1 text-[0.8125rem] font-semibold">{t("admin.act.signupsSection")}</span>
          <span className="text-[0.75rem] tabular-nums" style={{ color: "var(--muted)" }}>{signups.length}</span>
          <ChevronDown
            className="h-4 w-4 transition-transform"
            style={{ color: "var(--muted)", transform: showSignups ? "rotate(180deg)" : undefined }}
          />
        </button>
        {showSignups && (
          <ul className="flex flex-col px-3" style={{ borderTop: "1px solid var(--border)" }}>
            {signups.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <Avatar email={a.email} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.875rem] font-medium" dir="ltr">{a.email}</div>
                  <div className="text-[0.75rem]" style={{ color: "var(--muted)" }}>{t("admin.act.signup")}</div>
                </div>
                <span className="shrink-0 text-[0.75rem]" style={{ color: "var(--muted)" }}>{when(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function StatChip({ value, label, accent }: { value: number; label: string; accent?: string }) {
  return (
    <div className="rounded-xl p-2.5 text-center" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
      <div className="text-[1.375rem] font-bold leading-none tabular-nums" style={{ color: accent ?? "var(--fg)" }}>
        {value}
      </div>
      <div className="mt-1 text-[0.6875rem] font-medium leading-tight" style={{ color: "var(--muted)" }}>{label}</div>
    </div>
  );
}

function SectionLabel({ Icon, text, count }: { Icon: LucideIcon; text: string; count: number }) {
  return (
    <div className="mb-1 flex items-center gap-2 text-[0.8125rem] font-semibold">
      <Icon className="h-4 w-4" style={{ color: "var(--accent)" }} />
      <span>{text}</span>
      <span
        className="rounded-full px-1.5 py-0.5 text-[0.6875rem] font-semibold tabular-nums"
        style={{ background: "var(--chat-bg)", color: "var(--muted)", border: "1px solid var(--border)" }}
      >
        {count}
      </span>
    </div>
  );
}

function Avatar({ email, live, muted }: { email: string; live?: boolean; muted?: boolean }) {
  return (
    <span
      className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[0.8125rem] font-bold text-white"
      style={{ background: muted ? "var(--muted)" : avatarColor(email), opacity: muted ? 0.55 : 1 }}
    >
      {avatarInitial(email)}
      {live && (
        <span className="absolute -end-0.5 -top-0.5 flex h-3 w-3">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75" style={{ background: "#22c55e" }} />
          <span className="relative inline-flex h-3 w-3 rounded-full" style={{ background: "#22c55e", border: "2px solid var(--chat-bg)" }} />
        </span>
      )}
    </span>
  );
}

function SyncRow({ account, now, when, dim }: { account: SyncedAccount; now: number; when: (ms: number | null) => string; dim?: boolean }) {
  const { t } = usePrefs();
  const age = now - account.lastSyncAt;
  const live = age < LIVE_MS;
  const { key, count } = relParts(account.lastSyncAt, now);
  return (
    <li className="flex items-center gap-3 py-2.5" style={{ borderBottom: "1px solid var(--border)", opacity: dim ? 0.65 : 1 }}>
      <Avatar email={account.email} live={live} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.875rem] font-medium" dir="ltr">{account.email}</div>
        <div className="flex items-center gap-1.5 text-[0.75rem]" style={{ color: live ? "#15803d" : "var(--muted)" }}>
          <RefreshCw className="h-3 w-3 shrink-0" />
          {count != null ? t(key, { count }) : t(key)}
        </div>
      </div>
      <span className="shrink-0 text-[0.6875rem] tabular-nums" style={{ color: "var(--muted)" }}>{when(account.lastSyncAt)}</span>
    </li>
  );
}

// Horizontal 24h track: left = 24h ago, right = now. dir="ltr" keeps the axis
// chronological regardless of UI locale; labels are localized underneath.
function SyncTimeline({ users, now }: { users: SyncedAccount[]; now: number }) {
  const { t } = usePrefs();
  if (users.length === 0) return null;
  return (
    <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
      <div className="mb-2.5 text-[0.75rem] font-medium" style={{ color: "var(--muted)" }}>{t("admin.act.timelineTitle")}</div>
      <div dir="ltr" className="relative h-7">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full" style={{ background: "var(--border)" }} />
        {[0.25, 0.5, 0.75].map((f) => (
          <div key={f} className="absolute top-1/2 h-2 w-px -translate-y-1/2" style={{ left: `${f * 100}%`, background: "var(--border)" }} />
        ))}
        {users.map((u) => {
          const pos = Math.min(100, Math.max(0, (1 - (now - u.lastSyncAt) / DAY_MS) * 100));
          return (
            <span
              key={u.id}
              title={u.email}
              className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: `${pos}%`, background: avatarColor(u.email), border: "2px solid var(--chat-panel)" }}
            />
          );
        })}
      </div>
      <div dir="ltr" className="mt-1 flex justify-between text-[0.625rem]" style={{ color: "var(--muted)" }}>
        <span>{t("admin.act.ago24h")}</span>
        <span>{t("admin.act.now")}</span>
      </div>
    </div>
  );
}

// ── Data (everything physically stored in the server DB) ─────────────────────

function DataSection({
  inventory,
  accounts,
  when,
}: {
  inventory: AdminDataInventoryDTO | null;
  accounts: AdminAccountDTO[];
  when: (ms: number | null) => string;
}) {
  const { t } = usePrefs();
  const [openId, setOpenId] = useState<string | null>(null);
  const [records, setRecords] = useState<Record<string, AccountDataDTO>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [recErr, setRecErr] = useState<string | null>(null);

  async function toggle(id: string) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setRecErr(null);
    if (records[id]) return;
    setBusyId(id);
    try {
      const { data } = await api.adminAccountData(id);
      setRecords((r) => ({ ...r, [id]: data }));
    } catch (err) {
      setRecErr(err instanceof Error ? err.message : t("common.loadFailed"));
      setOpenId(null);
    } finally {
      setBusyId(null);
    }
  }

  if (!inventory) return null;
  const { db, avatar, tables } = inventory;

  const dbStats: { label: string; value: string }[] = [
    { label: t("admin.ov.dbSize"), value: formatBytes(db.bytes) },
    { label: t("admin.data.walSize"), value: formatBytes(db.walBytes) },
    { label: t("admin.data.pageSize"), value: formatBytes(db.pageSize) },
    { label: t("admin.data.pagesUsed"), value: formatNumber(db.pageCount) },
    { label: t("admin.data.pagesFree"), value: formatNumber(db.freePages) },
    { label: t("admin.data.journal"), value: db.journalMode.toUpperCase() || "—" },
  ];

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.data.intro")}</p>

      {/* Database file */}
      <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="mb-2 flex items-center gap-2 text-[0.875rem] font-semibold">
          <HardDrive className="h-4 w-4" style={{ color: "var(--accent)" }} />
          {t("admin.data.db")}
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
          {dbStats.map((s) => (
            <div key={s.label} className="flex items-center justify-between text-[0.75rem]">
              <span style={{ color: "var(--muted)" }}>{s.label}</span>
              <span className="font-semibold tabular-nums">{s.value}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Tables */}
      <div className="overflow-hidden rounded-xl" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="px-3 py-2 text-[0.875rem] font-semibold">{t("admin.data.tables")}</div>
        <table className="w-full text-[0.8125rem]">
          <thead>
            <tr style={{ color: "var(--muted)", borderTop: "1px solid var(--border)" }}>
              <th className="px-3 py-2 text-start font-semibold">{t("admin.data.tbl.name")}</th>
              <th className="px-2 py-2 text-end font-semibold">{t("admin.data.tbl.rows")}</th>
              <th className="px-2 py-2 text-end font-semibold">{t("admin.data.tbl.cols")}</th>
              <th className="px-3 py-2 text-end font-semibold">{t("admin.data.tbl.size")}</th>
            </tr>
          </thead>
          <tbody>
            {tables.map((tb) => (
              <tr key={tb.name} style={{ borderTop: "1px solid var(--border)" }}>
                <td className="px-3 py-2" dir="ltr">
                  <span className="font-medium">{tb.name}</span>
                  <span
                    className="ms-2 rounded-full px-1.5 py-0.5 text-[0.625rem] font-semibold"
                    style={
                      tb.durable
                        ? { background: "#dcfce7", color: "#15803d" }
                        : { background: "#fef3c7", color: "#b45309" }
                    }
                  >
                    {t(tb.durable ? "admin.data.durable" : "admin.data.ephemeral")}
                  </span>
                </td>
                <td className="px-2 py-2 text-end tabular-nums">{formatNumber(tb.rows)}</td>
                <td className="px-2 py-2 text-end tabular-nums">{tb.columns}</td>
                <td className="px-3 py-2 text-end tabular-nums">{tb.bytes ? formatBytes(tb.bytes) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Avatar cache */}
      <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="mb-1.5 flex items-center gap-2 text-[0.875rem] font-semibold">
          <Database className="h-4 w-4" style={{ color: "var(--accent)" }} />
          {t("admin.data.avatars")}
        </div>
        <p className="text-[0.8125rem]" style={{ color: "var(--muted)" }}>
          {t("admin.data.avatarsTotal", { count: formatNumber(avatar.total), size: formatBytes(avatar.bytes) })}
        </p>
        <p className="mt-1 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
          {t("admin.data.avatarsNote")}
        </p>
        {avatar.newest && (
          <p className="mt-1 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
            {t("admin.data.avatarsFresh", { newest: when(avatar.newest), oldest: when(avatar.oldest) })}
          </p>
        )}
        {avatar.bySource.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {avatar.bySource.map((s) => (
              <span
                key={s.source}
                className="rounded-full px-2 py-0.5 text-[0.6875rem]"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)", color: "var(--muted)" }}
                dir="ltr"
              >
                {s.source}: {formatNumber(s.count)}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Per-account records (drill-down) */}
      <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="mb-1 flex items-center gap-2 text-[0.875rem] font-semibold">
          <Users className="h-4 w-4" style={{ color: "var(--accent)" }} />
          {t("admin.data.accounts")}
        </div>
        <p className="mb-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>{t("admin.data.accountsIntro")}</p>
        {recErr && (
          <div className="mb-2 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>{recErr}</div>
        )}
        <ul className="flex flex-col gap-2">
          {accounts.map((a) => {
            const open = openId === a.id;
            return (
              <li key={a.id} className="overflow-hidden rounded-lg" style={{ border: "1px solid var(--border)", background: "var(--chat-bg)" }}>
                <button
                  onClick={() => toggle(a.id)}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-start"
                >
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium" dir="ltr">{a.email}</span>
                  <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>{when(a.createdAt)}</span>
                  {busyId === a.id ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" style={{ color: "var(--muted)" }} />
                  ) : (
                    <ChevronDown
                      className="h-4 w-4 shrink-0 transition-transform"
                      style={{ color: "var(--muted)", transform: open ? "rotate(180deg)" : undefined }}
                    />
                  )}
                </button>
                {open && records[a.id] && (
                  <div style={{ borderTop: "1px solid var(--border)" }}>
                    <AccountDataView data={records[a.id]} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

// ── Maintenance ─────────────────────────────────────────────────────────────

function MaintenanceSection({ accounts, onChanged }: { accounts: AdminAccountDTO[]; onChanged: () => void }) {
  const { t } = usePrefs();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteErr, setNoteErr] = useState(false);

  async function run(key: string, fn: () => Promise<unknown>, reloadAfter = false) {
    setBusy(key);
    setNote(null);
    setNoteErr(false);
    try {
      await fn();
      setNote(t("admin.mt.done"));
      if (reloadAfter) onChanged();
    } catch (err) {
      setNoteErr(true);
      setNote(err instanceof Error ? err.message : t("admin.mt.failed"));
    } finally {
      setBusy(null);
    }
  }

  const suspendedEmails = accounts.filter((a) => a.status === "suspended").map((a) => a.email);
  const suspended = suspendedEmails.length;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.mt.intro")}</p>
      {note && (
        <div
          className="rounded-lg px-3 py-2 text-sm"
          style={{ background: noteErr ? "#fee2e2" : "#dcfce7", color: noteErr ? "#b91c1c" : "#15803d" }}
        >
          {note}
        </div>
      )}

      {/* VACUUM */}
      <MaintCard title={t("admin.mt.vacuum")} hint={t("admin.mt.vacuumHint")}>
        <RunButton busy={busy === "vacuum"} onClick={() => run("vacuum", () => api.adminMaintenance({ action: "vacuum" }))} label={t("common.run")} />
      </MaintCard>

      {/* Purge suspended */}
      <MaintCard title={`${t("admin.mt.purge")}${suspended > 0 ? ` (${suspended})` : ""}`} hint={t("admin.mt.purgeHint")}>
        <RunButton
          busy={busy === "purge"}
          disabled={suspended === 0}
          danger
          onClick={() => {
            // Show EXACTLY which accounts will be permanently deleted before the
            // irreversible run — a dry-run preview, so the admin can't purge a
            // mis-suspended account on a vague "delete all suspended?".
            const preview = `${t("admin.mt.purgeConfirmList", { count: suspended })}\n\n${suspendedEmails.join("\n")}`;
            if (!window.confirm(preview)) return;
            run("purge", () => api.adminMaintenance({ action: "purgeSuspended" }), true);
          }}
          label={t("common.run")}
        />
      </MaintCard>
    </div>
  );
}

function MaintCard({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
      <div className="text-[0.875rem] font-semibold">{title}</div>
      <p className="mb-2.5 mt-0.5 text-[0.75rem]" style={{ color: "var(--muted)" }}>{hint}</p>
      {children}
    </div>
  );
}

function RunButton({
  busy,
  disabled,
  danger,
  onClick,
  label,
}: {
  busy: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={busy || disabled}
      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.8125rem] font-semibold text-white disabled:opacity-50"
      style={{ background: danger ? "#b91c1c" : "var(--accent)" }}
    >
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      {label}
    </button>
  );
}

function ActionButton({
  onClick,
  disabled,
  icon,
  label,
  fg,
  bg,
  border,
}: {
  onClick: () => void;
  disabled?: boolean;
  icon: React.ReactNode;
  label: string;
  fg: string;
  bg: string;
  border?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
      style={{ background: bg, color: fg, border: border ? `1px solid ${fg}` : undefined }}
    >
      {icon}
      {label}
    </button>
  );
}
