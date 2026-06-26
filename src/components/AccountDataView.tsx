"use client";

import { useState } from "react";
import {
  Mail,
  ShieldCheck,
  Database,
  RefreshCw,
  KeyRound,
  Hash,
  Calendar,
  Settings2,
  Image as ImageIcon,
  Code,
  Check,
  X,
} from "lucide-react";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { MessageKey } from "@/lib/i18n";
import type { AccountDataDTO } from "@/lib/api/dto";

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

export function formatBytes(n: number): string {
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

/** A titled, bordered group — mirrors the Settings screen's Section look. */
export function DataSection({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-3">
      <div
        className="flex items-center gap-2 px-4 pb-1.5 text-[0.75rem] font-semibold uppercase tracking-wide"
        style={{ color: "var(--accent)" }}
      >
        {icon}
        {title}
      </div>
      <div
        style={{
          background: "var(--chat-panel)",
          borderTop: "1px solid var(--border)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        {children}
      </div>
    </section>
  );
}

export function DataRow({
  icon,
  label,
  value,
  hint,
  last,
  mono,
}: {
  icon?: React.ReactNode;
  label: string;
  value: React.ReactNode;
  hint?: string;
  last?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="px-4 py-3" style={last ? undefined : { borderBottom: "1px solid var(--border)" }}>
      <div className="flex items-center gap-3">
        {icon && <span style={{ color: "var(--muted)" }}>{icon}</span>}
        <span className="flex-1 text-[0.875rem]">{label}</span>
        <span
          className={`max-w-[60%] truncate text-end text-[0.8125rem] ${mono ? "tabular-nums" : ""}`}
          style={{ color: "var(--muted)" }}
        >
          {value}
        </span>
      </div>
      {hint && (
        <p className="mt-1 ps-7 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** The full server-side record of ONE account, no secrets. Shared by the user's
 *  own "My data" screen and the admin per-account drill-down. */
export function AccountDataView({ data }: { data: AccountDataDTO }) {
  const { t, locale } = usePrefs();
  const [showJson, setShowJson] = useState(false);

  function when(ms: number | null): string {
    if (!ms) return t("common.none");
    return new Date(ms).toLocaleString(locale === "he" ? "he-IL" : "en-US", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const statusColor = STATUS_COLOR[data.status] ?? STATUS_COLOR.error;
  const prefEntries = Object.entries(data.prefs);

  return (
    <>
      {/* Identity */}
      <DataSection icon={<ShieldCheck className="h-4 w-4" />} title={t("mydata.section.identity")}>
        <DataRow icon={<Mail className="h-4 w-4" />} label={t("mydata.email")} value={<span dir="ltr">{data.email}</span>} />
        <DataRow label={t("mydata.displayName")} value={data.displayName || "—"} />
        <DataRow
          label={t("mydata.status")}
          value={
            <span className="rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold" style={{ background: statusColor.bg, color: statusColor.color }}>
              {t(STATUS_KEY[data.status] ?? "admin.status.error")}
            </span>
          }
        />
        <DataRow icon={<KeyRound className="h-4 w-4" />} label={t("mydata.authType")} value={data.authType} />
        <DataRow icon={<Hash className="h-4 w-4" />} label={t("mydata.id")} value={<span dir="ltr">{data.id}</span>} mono />
        <DataRow icon={<Calendar className="h-4 w-4" />} label={t("mydata.created")} value={when(data.createdAt)} />
        <DataRow icon={<RefreshCw className="h-4 w-4" />} label={t("mydata.lastSync")} value={when(data.lastSyncAt)} last />
      </DataSection>

      {/* Connection */}
      <DataSection icon={<Database className="h-4 w-4" />} title={t("mydata.section.connection")}>
        <DataRow label={t("mydata.connection")} value={<span dir="ltr">{data.imapHost}:{data.imapPort}</span>} />
        <DataRow
          icon={<KeyRound className="h-4 w-4" />}
          label={t("mydata.password")}
          value={
            data.passwordStored ? (
              <span style={{ color: "#b45309" }}>{t("mydata.passwordStored")}</span>
            ) : (
              <span className="inline-flex items-center gap-1" style={{ color: "#15803d" }}>
                <Check className="h-3.5 w-3.5" />
              </span>
            )
          }
          hint={data.passwordStored ? undefined : t("mydata.passwordNotStored")}
          last
        />
      </DataSection>

      {/* Preferences */}
      <DataSection icon={<Settings2 className="h-4 w-4" />} title={t("mydata.section.prefs")}>
        <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
          <p className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {prefEntries.length === 0 ? t("mydata.prefsEmpty") : t("mydata.prefsCount", { count: prefEntries.length })}
          </p>
        </div>
        {prefEntries.map(([k, v]) => (
          <DataRow key={k} label={k} value={prettyValue(v)} mono />
        ))}
        {prefEntries.length > 0 && (
          <div className="px-4 py-3">
            <button
              onClick={() => setShowJson((s) => !s)}
              className="inline-flex items-center gap-1.5 text-[0.75rem] font-medium"
              style={{ color: "var(--accent)" }}
            >
              <Code className="h-3.5 w-3.5" />
              {showJson ? t("mydata.hideJson") : t("mydata.rawJson")}
            </button>
            {showJson && (
              <pre
                dir="ltr"
                className="mt-2 max-h-72 overflow-auto rounded-lg p-3 text-[0.6875rem] leading-relaxed"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
              >
                {JSON.stringify(data.prefs, null, 2)}
              </pre>
            )}
          </div>
        )}
      </DataSection>

      {/* Avatar cache */}
      <DataSection icon={<ImageIcon className="h-4 w-4" />} title={t("mydata.section.avatar")}>
        {data.avatar.cached ? (
          <>
            <DataRow
              label={t("mydata.avatarFetched")}
              value={when(data.avatar.fetchedAt)}
            />
            <DataRow label={t("admin.data.tbl.size")} value={formatBytes(data.avatar.bytes)} hint={t("mydata.avatarCached", { source: data.avatar.source ?? "—" })} last mono />
          </>
        ) : (
          <div className="flex items-center gap-2 px-4 py-3 text-[0.8125rem]" style={{ color: "var(--muted)" }}>
            <X className="h-4 w-4" />
            {t("mydata.avatarNone")}
          </div>
        )}
      </DataSection>
    </>
  );
}

/** Render a pref value compactly: scalars as-is, objects/arrays as JSON. */
function prettyValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "✓" : "✗";
  if (typeof v === "string") return v === "" ? "—" : v;
  if (typeof v === "number") return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 80 ? `${s.slice(0, 80)}…` : s;
  } catch {
    return String(v);
  }
}
