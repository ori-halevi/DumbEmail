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
  Mail,
  HardDrive,
  ShieldCheck,
  Server,
  ChevronDown,
  type LucideIcon,
} from "lucide-react";
import { Header } from "@/components/Header";
import { useScreenBack } from "@/components/util/useBackClose";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { MessageKey } from "@/lib/i18n";
import { api, type AdminStatus } from "@/lib/client/api";
import { formatNumber } from "@/lib/client/format";
import type { AccountDataDTO, AdminAccountDTO, AdminDataInventoryDTO, AdminOverviewDTO } from "@/lib/api/dto";
import { AccountDataView } from "@/components/AccountDataView";

type TabId = "overview" | "users" | "activity" | "storage" | "data" | "maintenance";

const TABS: { id: TabId; labelKey: MessageKey; Icon: LucideIcon }[] = [
  { id: "overview", labelKey: "admin.tab.overview", Icon: LayoutDashboard },
  { id: "users", labelKey: "admin.tab.users", Icon: Users },
  { id: "activity", labelKey: "admin.tab.activity", Icon: Activity },
  { id: "storage", labelKey: "admin.tab.storage", Icon: Database },
  { id: "data", labelKey: "admin.tab.data", Icon: Server },
  { id: "maintenance", labelKey: "admin.tab.maintenance", Icon: Wrench },
];

const STATUS_COLOR: Record<string, { color: string; bg: string }> = {
  active: { color: "#15803d", bg: "#dcfce7" },
  pending: { color: "#b45309", bg: "#fef3c7" },
  suspended: { color: "#b91c1c", bg: "#fee2e2" },
  error: { color: "#b91c1c", bg: "#fee2e2" },
};
const STATUS_KEY: Record<string, MessageKey> = {
  active: "admin.status.active",
  pending: "admin.status.pending",
  suspended: "admin.status.suspended",
  error: "admin.status.error",
};

function formatBytes(n: number): string {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

export function AdminScreen({ myEmail }: { myEmail: string }) {
  const { t, locale } = usePrefs();
  const [tab, setTab] = useState<TabId>("overview");
  const [accounts, setAccounts] = useState<AdminAccountDTO[]>([]);
  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [inventory, setInventory] = useState<AdminDataInventoryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Let the native browser Back pop back up to the inbox (this just clears any
  // stale Back-guard the screen we came from left armed — see useScreenBack).
  // The lateral tabs aren't a drill-down, so Back leaves the screen, not the tab.
  useScreenBack();

  const when = useCallback(
    (ms: number | null): string =>
      ms
        ? new Date(ms).toLocaleString(locale === "he" ? "he-IL" : "en-US", {
            day: "2-digit",
            month: "2-digit",
            year: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : t("common.none"),
    [locale, t],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const [{ accounts }, { overview }, { inventory }] = await Promise.all([
        api.adminAccounts(),
        api.adminStats(),
        api.adminDataInventory(),
      ]);
      setAccounts(accounts);
      setOverview(overview);
      setInventory(inventory);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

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
            {tab === "activity" && <ActivitySection accounts={accounts} when={when} />}
            {tab === "storage" && <StorageSection accounts={accounts} dbBytes={overview?.dbBytes ?? 0} />}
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
    { label: t("admin.ov.messages"), value: formatNumber(overview.messages), icon: Mail },
    { label: t("admin.ov.contacts"), value: formatNumber(overview.contacts), icon: Users },
    { label: t("admin.ov.attachments"), value: `${formatNumber(overview.attachments)} · ${formatBytes(overview.attachmentBytes)}`, icon: Database },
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

  if (accounts.length === 0)
    return <p className="py-10 text-center text-sm" style={{ color: "var(--muted)" }}>{t("admin.empty")}</p>;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.gateHint")}</p>
      {error && (
        <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>{error}</div>
      )}
      <ul className="flex flex-col gap-2">
        {accounts.map((a) => {
          const color = STATUS_COLOR[a.status] ?? STATUS_COLOR.error;
          const isMe = a.email.toLowerCase() === myEmail.toLowerCase();
          const busy = busyId === a.id;
          return (
            <li key={a.id} className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium" dir="ltr">{a.email}</span>
                    {isMe && <span className="text-xs" style={{ color: "var(--muted)" }}>{t("common.you")}</span>}
                  </div>
                  <div className="mt-0.5 text-xs" style={{ color: "var(--muted)" }}>
                    {t("admin.meta", { created: when(a.createdAt), sync: when(a.lastSyncAt) })} · {t("common.messages", { count: a.messages })}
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
    </div>
  );
}

// ── Activity ────────────────────────────────────────────────────────────────

function ActivitySection({ accounts, when }: { accounts: AdminAccountDTO[]; when: (ms: number | null) => string }) {
  const { t } = usePrefs();
  const events = useMemo(() => {
    const list: { email: string; type: "signup" | "sync"; ts: number }[] = [];
    for (const a of accounts) {
      list.push({ email: a.email, type: "signup", ts: a.createdAt });
      if (a.lastSyncAt) list.push({ email: a.email, type: "sync", ts: a.lastSyncAt });
    }
    return list.sort((x, y) => y.ts - x.ts);
  }, [accounts]);

  if (events.length === 0)
    return <p className="py-10 text-center text-sm" style={{ color: "var(--muted)" }}>{t("admin.act.empty")}</p>;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.act.intro")}</p>
      <ul className="flex flex-col">
        {events.map((e, i) => (
          <li key={`${e.email}-${e.type}-${i}`} className="flex items-center gap-3 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
              {e.type === "signup" ? (
                <UserPlus className="h-4 w-4" style={{ color: "var(--accent)" }} />
              ) : (
                <RefreshCw className="h-4 w-4" style={{ color: "var(--muted)" }} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[0.875rem] font-medium" dir="ltr">{e.email}</div>
              <div className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {e.type === "signup" ? t("admin.act.signup") : t("admin.act.lastSync")}
              </div>
            </div>
            <span className="shrink-0 text-[0.75rem]" style={{ color: "var(--muted)" }}>{when(e.ts)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Storage ─────────────────────────────────────────────────────────────────

function StorageSection({ accounts, dbBytes }: { accounts: AdminAccountDTO[]; dbBytes: number }) {
  const { t } = usePrefs();
  const sorted = useMemo(() => [...accounts].sort((a, b) => b.attachmentBytes - a.attachmentBytes || b.messages - a.messages), [accounts]);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.st.intro")}</p>
      <div className="flex items-center gap-2 rounded-xl px-4 py-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <HardDrive className="h-5 w-5" style={{ color: "var(--accent)" }} />
        <span className="flex-1 text-[0.875rem]">{t("admin.st.totalDb")}</span>
        <span className="font-bold">{formatBytes(dbBytes)}</span>
      </div>

      {sorted.length === 0 ? (
        <p className="py-6 text-center text-sm" style={{ color: "var(--muted)" }}>{t("admin.st.empty")}</p>
      ) : (
        <div className="overflow-hidden rounded-xl" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
          <table className="w-full text-[0.8125rem]">
            <thead>
              <tr style={{ color: "var(--muted)" }}>
                <th className="px-3 py-2 text-start font-semibold">{t("admin.st.user")}</th>
                <th className="px-2 py-2 text-end font-semibold">{t("admin.st.messages")}</th>
                <th className="px-2 py-2 text-end font-semibold">{t("admin.st.attachments")}</th>
                <th className="px-3 py-2 text-end font-semibold">{t("admin.st.size")}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((a) => (
                <tr key={a.id} style={{ borderTop: "1px solid var(--border)" }}>
                  <td className="max-w-[160px] truncate px-3 py-2" dir="ltr">{a.email}</td>
                  <td className="px-2 py-2 text-end tabular-nums">{formatNumber(a.messages)}</td>
                  <td className="px-2 py-2 text-end tabular-nums">{formatNumber(a.attachments)}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{formatBytes(a.attachmentBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
  const { db, avatar, tables, config } = inventory;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("admin.data.intro")}</p>

      {/* Database file */}
      <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="mb-2 flex items-center gap-2 text-[0.875rem] font-semibold">
          <HardDrive className="h-4 w-4" style={{ color: "var(--accent)" }} />
          {t("admin.data.db")}
        </div>
        <div className="flex items-center justify-between text-[0.8125rem]">
          <span style={{ color: "var(--muted)" }}>{t("admin.ov.dbSize")}</span>
          <span className="font-bold tabular-nums">{formatBytes(db.bytes)}</span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[0.75rem]" style={{ color: "var(--muted)" }}>
          <span>{t("admin.data.pages", { used: formatNumber(db.pageCount), free: formatNumber(db.freePages) })}</span>
          <span>{t("admin.data.journal")}: {db.journalMode.toUpperCase()}</span>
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

      {/* Server configuration */}
      <div className="rounded-xl p-3" style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}>
        <div className="mb-2 flex items-center gap-2 text-[0.875rem] font-semibold">
          <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent)" }} />
          {t("admin.data.config")}
        </div>
        <ul className="flex flex-col gap-1.5">
          {config.map((c) => (
            <li key={c.key} className="flex items-center justify-between text-[0.8125rem]">
              <span>{t(c.key as MessageKey)}</span>
              <span
                className="rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold"
                style={c.on ? { background: "#dcfce7", color: "#15803d" } : { background: "var(--chat-bg)", color: "var(--muted)", border: "1px solid var(--border)" }}
              >
                {t(c.on ? "admin.data.on" : "admin.data.off")}
              </span>
            </li>
          ))}
        </ul>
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
  const [clearId, setClearId] = useState("");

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

  const suspended = accounts.filter((a) => a.status === "suspended").length;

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

      {/* Clear a user's cache */}
      <MaintCard title={t("admin.mt.clearCache")} hint={t("admin.mt.clearCacheHint")}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={clearId}
            onChange={(e) => setClearId(e.target.value)}
            className="h-9 rounded-lg px-2 text-[0.8125rem] outline-none"
            style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
            dir="ltr"
          >
            <option value="">{t("admin.mt.clearCachePick")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.email}</option>
            ))}
          </select>
          <RunButton
            busy={busy === "clearCache"}
            disabled={!clearId}
            onClick={() => {
              const acc = accounts.find((a) => a.id === clearId);
              if (!acc) return;
              if (!window.confirm(t("admin.mt.clearCacheConfirm", { email: acc.email }))) return;
              run("clearCache", () => api.adminMaintenance({ action: "clearCache", accountId: clearId }), true);
            }}
            label={t("common.run")}
          />
        </div>
      </MaintCard>

      {/* Purge suspended */}
      <MaintCard title={`${t("admin.mt.purge")}${suspended > 0 ? ` (${suspended})` : ""}`} hint={t("admin.mt.purgeHint")}>
        <RunButton
          busy={busy === "purge"}
          disabled={suspended === 0}
          danger
          onClick={() => {
            if (!window.confirm(t("admin.mt.purgeConfirm"))) return;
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
