"use client";

import { isNativeShell } from "@/lib/client/shell";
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
  Code,
} from "lucide-react";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { MessageKey, TFunction } from "@/lib/i18n";
import type { AccountDataDTO } from "@/lib/api/dto";
import { STATUS_COLOR, STATUS_KEY } from "@/lib/client/account-status";

// Re-exported for existing callers that import it from here (e.g. StartScreen);
// the implementation now lives in the shared client/format module.
export { formatBytes } from "@/lib/client/format";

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
      {/* Wraps, like the settings rows: at a large system font a label beside
          its value is wider than the screen, and a rigid line pushes the whole
          panel sideways rather than giving way. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {icon && <span className="shrink-0" style={{ color: "var(--muted)" }}>{icon}</span>}
        <span className="min-w-0 flex-1 text-[0.875rem]">{label}</span>
        <span
          className={`min-w-0 max-w-full truncate text-end text-[0.8125rem] ${mono ? "tabular-nums" : ""}`}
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
 *  own "My data" screen (simple=true: only what we keep, in plain language) and
 *  the admin per-account drill-down (simple=false: the full technical record). */
export function AccountDataView({ data, simple }: { data: AccountDataDTO; simple?: boolean }) {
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
  const statusBadge = (
    <span className="rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold" style={{ background: statusColor.bg, color: statusColor.color }}>
      {t(STATUS_KEY[data.status] ?? "admin.status.error")}
    </span>
  );
  // Friendly, plain-language settings (known keys only — internal keys like the
  // active-signature id never surface).
  const friendlyPrefs = PREF_ORDER.filter((k) => k in data.prefs);
  const prefEntries = Object.entries(data.prefs);

  // WHAT IS ACTUALLY HELD — and the route already knows.
  //
  // `app_password_enc` does not contain the person's password: login stores a
  // placeholder there (ZERO_STATE_PLACEHOLDER) and the real secret never leaves
  // the device. The route computes `passwordStored` from exactly that, and the
  // screen ignored it — printing the placeholder's ciphertext under "Password
  // (encrypted)", which told the person we keep their password when we never
  // have. Nothing here may suggest their data sits anywhere but their own
  // device, so the normal case states the plain fact and names where the
  // password really lives.
  const passwordHashRow = !data.passwordStored ? (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <KeyRound className="h-4 w-4" style={{ color: "var(--muted)" }} />
        <span className="min-w-0 flex-1 text-[0.875rem]">{t("mydata.passwordNone")}</span>
        <span className="text-[0.875rem]" style={{ color: "var(--muted)" }}>
          {t("mydata.passwordNoneValue")}
        </span>
      </div>
      <p className="mt-1 ps-7 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
        {t(isNativeShell() ? "mydata.passwordNoneHintNative" : "mydata.passwordNoneHint")}
      </p>
    </div>
  ) : (
    // A real secret at rest. Not reachable in the current design; kept so that
    // if one ever IS stored, this screen shows it rather than hiding it.
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <KeyRound className="h-4 w-4" style={{ color: "var(--muted)" }} />
        <span className="min-w-0 flex-1 text-[0.875rem]">{t("mydata.passwordHash")}</span>
      </div>
      <p dir="ltr" className="mt-1 ps-7 break-all font-mono text-[0.625rem]" style={{ color: "var(--muted)" }}>
        {data.passwordEnc || "—"}
      </p>
      <p className="mt-1 ps-7 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
        {t(isNativeShell() ? "mydata.passwordHashHintNative" : "mydata.passwordHashHint")}
      </p>
    </div>
  );

  // ── The user's own view: ONLY what we actually keep, plainly, all on-screen
  //    (no collapse, no "what we don't keep", empty fields omitted). ──
  if (simple) {
    const lastIdentityIsStarted = !!data.startedAt;
    return (
      <>
        {/* Account details */}
        <DataSection icon={<ShieldCheck className="h-4 w-4" />} title={t("mydata.section.identity")}>
          <DataRow icon={<Mail className="h-4 w-4" />} label={t("mydata.email")} value={<span dir="ltr">{data.email}</span>} />
          {data.displayName && <DataRow label={t("mydata.displayName")} value={data.displayName} />}
          {/* Internal columns of the accounts row — a local bookkeeping id and
              which sign-in path was used. NOT a record of the person's data:
              none of that is ever held anywhere but their own device (Law 2),
              and nothing on this screen may suggest otherwise. Shown on the web
              only because the author reads it while debugging his own mailbox;
              in the app a row reading "f3a9c1…" just asks the person a question
              they cannot answer. */}
          {!isNativeShell() && (
            <DataRow icon={<Hash className="h-4 w-4" />} label={t("mydata.id")} value={<span dir="ltr">{data.id}</span>} mono />
          )}
          <DataRow icon={<Calendar className="h-4 w-4" />} label={t("mydata.created")} value={when(data.createdAt)} last={!lastIdentityIsStarted} />
          {lastIdentityIsStarted && (
            <DataRow icon={<Calendar className="h-4 w-4" />} label={t("mydata.started")} value={when(data.startedAt)} last />
          )}
        </DataSection>

        {/* Connection & security — the server, how we sign in, and the encrypted
            credential we hold (the password itself is never kept). */}
        <DataSection icon={<Database className="h-4 w-4" />} title={t("mydata.section.connection")}>
          <DataRow label={t("mydata.connection")} value={<span dir="ltr">{data.imapHost}:{data.imapPort}</span>} />
          {!isNativeShell() && (
            <DataRow icon={<KeyRound className="h-4 w-4" />} label={t("mydata.authType")} value={data.authType} />
          )}
          {/* Same dead concept as the settings row: the approval gate does
              not exist in the app, so this can only ever read "Approved". */}
          {!isNativeShell() && <DataRow label={t("mydata.status")} value={statusBadge} />}
          {passwordHashRow}
        </DataSection>

        {/* Your settings */}
        <DataSection icon={<Settings2 className="h-4 w-4" />} title={t("mydata.section.prefs")}>
          <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
            <p className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
              {prefEntries.length === 0 ? t("mydata.prefsEmpty") : t("mydata.prefsCount")}
            </p>
          </div>
          {friendlyPrefs.map((k) => (
            <DataRow key={k} label={t(PREF_LABEL[k])} value={prefValueText(k, data.prefs[k], t)} />
          ))}
        </DataSection>
      </>
    );
  }

  // ── Admin drill-down: the full technical record. ──
  return (
    <>
      <DataSection icon={<ShieldCheck className="h-4 w-4" />} title={t("mydata.section.identity")}>
        <DataRow icon={<Mail className="h-4 w-4" />} label={t("mydata.email")} value={<span dir="ltr">{data.email}</span>} />
        <DataRow label={t("mydata.displayName")} value={data.displayName || "—"} />
        <DataRow label={t("mydata.status")} value={statusBadge} />
        <DataRow icon={<KeyRound className="h-4 w-4" />} label={t("mydata.authType")} value={data.authType} />
        <DataRow icon={<Hash className="h-4 w-4" />} label={t("mydata.id")} value={<span dir="ltr">{data.id}</span>} mono />
        <DataRow icon={<Calendar className="h-4 w-4" />} label={t("mydata.created")} value={when(data.createdAt)} />
        <DataRow icon={<RefreshCw className="h-4 w-4" />} label={t("mydata.lastSync")} value={when(data.lastSyncAt)} />
        <DataRow icon={<Calendar className="h-4 w-4" />} label={t("mydata.started")} value={when(data.startedAt)} last />
      </DataSection>

      <DataSection icon={<Database className="h-4 w-4" />} title={t("mydata.section.connection")}>
        <DataRow label={t("mydata.connection")} value={<span dir="ltr">{data.imapHost}:{data.imapPort}</span>} />
        {passwordHashRow}
      </DataSection>

      <DataSection icon={<Settings2 className="h-4 w-4" />} title={t("mydata.section.prefs")}>
        <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
          <p className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {prefEntries.length === 0 ? t("mydata.prefsEmpty") : t("mydata.prefsCount")}
          </p>
        </div>
        {prefEntries.map(([k, v]) => {
          // Friendly label + value for known settings (same as the user view),
          // falling back to the raw key for anything we don't have a name for.
          const known = k in PREF_LABEL;
          return (
            <DataRow
              key={k}
              label={known ? t(PREF_LABEL[k]) : k}
              value={known ? prefValueText(k, v, t) : prettyValue(v)}
              mono={!known}
            />
          );
        })}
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
    </>
  );
}

// Plain-language labels for the settings we keep. Keys NOT listed here (internal
// ids, anything we don't have a friendly name for) are hidden from the user view.
// The order is the display order.
const PREF_LABEL: Record<string, MessageKey> = {
  lang: "mydata.pref.lang",
  theme: "mydata.pref.theme",
  chatWallpaper: "mydata.pref.wallpaper",
  autoSync: "mydata.pref.autoSync",
  syncIntervalSec: "mydata.pref.syncInterval",
  syncBurst: "mydata.pref.syncBurst",
  enterToSend: "mydata.pref.enterToSend",
  loadRemoteImages: "mydata.pref.loadImages",
  readReceipts: "mydata.pref.readReceipts",
  signature: "mydata.pref.signature",
  signatures: "mydata.pref.signatures",
  undoSend: "mydata.pref.undoSend",
  undoSendSeconds: "mydata.pref.undoSeconds",
  composeFont: "mydata.pref.font",
  composeSize: "mydata.pref.size",
  composeColor: "mydata.pref.color",
};
const PREF_ORDER = Object.keys(PREF_LABEL);

/** A friendly, human-readable value for a known setting (no raw enum tokens). */
function prefValueText(key: string, v: unknown, t: TFunction): string {
  if (typeof v === "boolean") return t(v ? "admin.data.on" : "admin.data.off");
  switch (key) {
    case "lang":
      return t(`lang.${v}` as MessageKey);
    case "theme":
      return t(`theme.${v}` as MessageKey);
    case "chatWallpaper":
      return t(`wallpaper.${v}` as MessageKey);
    case "composeFont":
      return t(`settings.compose.font.${v}` as MessageKey);
    case "signatures":
      return Array.isArray(v) ? String(v.length) : "—";
    case "signature":
      return typeof v === "string" && v.trim() ? "✓" : "—";
    case "composeSize":
      return !v ? t("settings.compose.sizeDefault") : String(v);
    case "composeColor":
      return typeof v === "string" && v ? v : t("admin.data.off");
    default:
      return v === null || v === undefined || v === "" ? "—" : String(v);
  }
}

/** Compact raw value for the admin view: scalars as-is, objects/arrays as JSON. */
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
