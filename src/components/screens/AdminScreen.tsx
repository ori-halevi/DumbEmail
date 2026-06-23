"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  Clock,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Ban,
} from "lucide-react";
import { api, type AdminStatus } from "@/lib/client/api";
import type { AdminAccountDTO } from "@/lib/api/dto";

const STATUS_META: Record<
  string,
  { label: string; color: string; bg: string }
> = {
  active: { label: "מאושר", color: "#15803d", bg: "#dcfce7" },
  pending: { label: "ממתין לאישור", color: "#b45309", bg: "#fef3c7" },
  suspended: { label: "מושעה", color: "#b91c1c", bg: "#fee2e2" },
  error: { label: "שגיאה", color: "#b91c1c", bg: "#fee2e2" },
};

function when(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("he-IL", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AdminScreen({ myEmail }: { myEmail: string }) {
  const router = useRouter();
  const [accounts, setAccounts] = useState<AdminAccountDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const { accounts } = await api.adminAccounts();
      setAccounts(accounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "טעינה נכשלה");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function setStatus(id: string, status: AdminStatus) {
    setBusyId(id);
    setError(null);
    // Optimistic: reflect the new status immediately, roll back on failure.
    const prev = accounts;
    setAccounts((list) =>
      list.map((a) => (a.id === id ? { ...a, status } : a)),
    );
    try {
      await api.adminSetStatus(id, status);
    } catch (err) {
      setAccounts(prev);
      setError(err instanceof Error ? err.message : "העדכון נכשל");
    } finally {
      setBusyId(null);
    }
  }

  const pendingCount = accounts.filter((a) => a.status === "pending").length;

  return (
    <div className="app-screen flex flex-col" style={{ background: "var(--chat-bg)" }}>
      <header
        className="flex items-center gap-3 px-4 py-3"
        style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}
      >
        <button
          onClick={() => router.push("/chats")}
          className="flex h-9 w-9 items-center justify-center rounded-full"
          style={{ color: "var(--muted)" }}
          aria-label="חזרה"
        >
          <ArrowRight className="h-5 w-5" />
        </button>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" style={{ color: "var(--accent)" }} />
          <h1 className="text-lg font-bold">ניהול משתמשים</h1>
        </div>
        <button
          onClick={load}
          className="ms-auto flex h-9 w-9 items-center justify-center rounded-full"
          style={{ color: "var(--muted)" }}
          aria-label="רענון"
        >
          <RefreshCw className={`h-5 w-5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        <p className="mb-4 text-sm" style={{ color: "var(--muted)" }}>
          {pendingCount > 0
            ? `${pendingCount} חשבונות ממתינים לאישור.`
            : "אין חשבונות שממתינים לאישור."}{" "}
          חשבון מאושר יכול לסנכרן ולשלוח; ממתין/מושעה — חסום.
        </p>

        {error && (
          <div
            className="mb-3 rounded-lg px-3 py-2 text-sm"
            style={{ background: "#fee2e2", color: "#b91c1c" }}
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-10" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : accounts.length === 0 ? (
          <p className="py-10 text-center text-sm" style={{ color: "var(--muted)" }}>
            עדיין אין חשבונות.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {accounts.map((a) => {
              const meta = STATUS_META[a.status] ?? STATUS_META.error;
              const isMe = a.email.toLowerCase() === myEmail.toLowerCase();
              const busy = busyId === a.id;
              return (
                <li
                  key={a.id}
                  className="rounded-xl p-3"
                  style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
                >
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium" dir="ltr">
                          {a.email}
                        </span>
                        {isMe && (
                          <span className="text-xs" style={{ color: "var(--muted)" }}>
                            (אתה)
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs" style={{ color: "var(--muted)" }}>
                        נוצר {when(a.createdAt)} · סנכרון אחרון {when(a.lastSyncAt)}
                      </div>
                    </div>
                    <span
                      className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium"
                      style={{ background: meta.bg, color: meta.color }}
                    >
                      {meta.label}
                    </span>
                  </div>

                  <div className="mt-3 flex items-center gap-2">
                    {busy && (
                      <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--muted)" }} />
                    )}
                    {a.status !== "active" && (
                      <ActionButton
                        onClick={() => setStatus(a.id, "active")}
                        disabled={busy}
                        icon={<Check className="h-4 w-4" />}
                        label="אשר"
                        fg="#15803d"
                        bg="#dcfce7"
                      />
                    )}
                    {a.status === "active" && !isMe && (
                      <ActionButton
                        onClick={() => setStatus(a.id, "suspended")}
                        disabled={busy}
                        icon={<Ban className="h-4 w-4" />}
                        label="השעה"
                        fg="#b91c1c"
                        bg="#fee2e2"
                      />
                    )}
                    {a.status === "suspended" && (
                      <ActionButton
                        onClick={() => setStatus(a.id, "pending")}
                        disabled={busy}
                        icon={<Clock className="h-4 w-4" />}
                        label="העבר להמתנה"
                        fg="#b45309"
                        bg="#fef3c7"
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function ActionButton({
  onClick,
  disabled,
  icon,
  label,
  fg,
  bg,
}: {
  onClick: () => void;
  disabled?: boolean;
  icon: React.ReactNode;
  label: string;
  fg: string;
  bg: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
      style={{ background: bg, color: fg }}
    >
      {icon}
      {label}
    </button>
  );
}
