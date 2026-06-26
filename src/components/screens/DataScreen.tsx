"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ShieldCheck,
  Download,
  Loader2,
  Smartphone,
  Lock,
  Mail,
  Users,
  Paperclip,
  FileText,
  Search,
} from "lucide-react";
import { Header } from "@/components/Header";
import { useScreenBack } from "@/components/util/useBackClose";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import type { MessageKey } from "@/lib/i18n";
import type { MyDataDTO } from "@/lib/api/dto";
import { AccountDataView, DataSection } from "@/components/AccountDataView";

const STATUS_KEY: Record<string, MessageKey> = {
  active: "admin.status.active",
  pending: "admin.status.pending",
  suspended: "admin.status.suspended",
  error: "admin.status.error",
};

const NOT_STORED: { icon: typeof Mail; key: MessageKey }[] = [
  { icon: Mail, key: "mydata.ns.mail" },
  { icon: Users, key: "mydata.ns.contacts" },
  { icon: Paperclip, key: "mydata.ns.attachments" },
  { icon: FileText, key: "mydata.ns.drafts" },
  { icon: Search, key: "mydata.ns.search" },
];

// The user's own data-transparency view — a calm, readable tour of the (tiny)
// footprint the server keeps about them, ending with everything it deliberately
// does NOT keep. Strictly self: the API only ever returns the caller's account.
export function DataScreen() {
  const { t } = usePrefs();
  useScreenBack();

  const [payload, setPayload] = useState<MyDataDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPayload(await api.accountData());
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  function exportJson() {
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dumbemail-mydata-${payload.data.email}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="app-screen mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      <Header
        back
        backHref="/settings"
        start={<ShieldCheck className="ms-1 h-6 w-6" style={{ color: "var(--accent)" }} />}
        title={t("mydata.title")}
        subtitle={t("mydata.subtitle")}
        actions={
          payload && (
            <button
              onClick={exportJson}
              className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-medium active:bg-black/10"
              aria-label={t("mydata.export")}
            >
              <Download className="h-4 w-4" />
              <span className="hidden sm:inline">{t("mydata.export")}</span>
            </button>
          )
        }
      />

      <div className="scroll-area flex-1 overflow-y-auto pb-10">
        {error && (
          <div className="mx-4 mt-3 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-16" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : payload ? (
          <>
            {/* Reassurance intro */}
            <div
              className="mx-4 mt-4 flex items-start gap-3 rounded-xl px-4 py-3"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            >
              <Lock className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
              <p className="text-[0.8125rem] leading-relaxed">{t("mydata.intro")}</p>
            </div>

            <AccountDataView data={payload.data} />

            {/* Signed-in mailboxes (this browser) */}
            <DataSection icon={<Smartphone className="h-4 w-4" />} title={t("mydata.section.sessions")}>
              <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
                <p className="text-[0.75rem]" style={{ color: "var(--muted)" }}>{t("mydata.sessionsIntro")}</p>
              </div>
              {payload.session.accounts.map((a, i) => (
                <div
                  key={a.email}
                  className="flex items-center gap-2 px-4 py-3"
                  style={i === payload.session.accounts.length - 1 ? undefined : { borderBottom: "1px solid var(--border)" }}
                >
                  <span className="min-w-0 flex-1 truncate text-[0.875rem]" dir="ltr">{a.email}</span>
                  {a.email.toLowerCase() === payload.session.activeEmail.toLowerCase() && (
                    <span className="text-[0.6875rem]" style={{ color: "var(--accent)" }}>●</span>
                  )}
                  <span className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
                    {t(STATUS_KEY[a.status] ?? "admin.status.error")}
                  </span>
                </div>
              ))}
            </DataSection>

            {/* What the server never keeps */}
            <DataSection icon={<ShieldCheck className="h-4 w-4" />} title={t("mydata.section.notStored")}>
              <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border)" }}>
                <p className="text-[0.8125rem] leading-relaxed" style={{ color: "var(--muted)" }}>{t("mydata.notStoredIntro")}</p>
              </div>
              {NOT_STORED.map((n, i) => (
                <div
                  key={n.key}
                  className="flex items-center gap-3 px-4 py-3"
                  style={i === NOT_STORED.length - 1 ? undefined : { borderBottom: "1px solid var(--border)" }}
                >
                  <n.icon className="h-4 w-4 shrink-0" style={{ color: "#15803d" }} />
                  <span className="flex-1 text-[0.875rem]">{t(n.key)}</span>
                  <span className="text-[0.6875rem]" style={{ color: "#15803d" }}>✓</span>
                </div>
              ))}
            </DataSection>
          </>
        ) : null}
      </div>
    </div>
  );
}
