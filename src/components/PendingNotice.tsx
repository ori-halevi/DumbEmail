"use client";

import { useRouter } from "next/navigation";
import { Hourglass, Ban, LogOut } from "lucide-react";
import { api } from "@/lib/client/api";
import { useT } from "@/components/prefs/PrefsProvider";

// Shown instead of the app when the logged-in account isn't 'active' yet — i.e.
// awaiting the operator's approval, or suspended. The session is real (creds were
// verified), the data routes are just gated until an admin flips the status.
export function PendingNotice({
  status,
  email,
}: {
  status: string;
  email: string;
}) {
  const router = useRouter();
  const t = useT();
  const suspended = status === "suspended";

  async function logout() {
    try {
      await api.logout();
    } finally {
      router.replace("/login");
    }
  }

  return (
    <div
      className="app-screen flex flex-col items-center justify-center px-5 text-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-6 shadow-xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        <div
          className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl"
          style={{ background: suspended ? "#fee2e2" : "#fef3c7" }}
        >
          {suspended ? (
            <Ban className="h-9 w-9" style={{ color: "#b91c1c" }} />
          ) : (
            <Hourglass className="h-9 w-9" style={{ color: "#b45309" }} />
          )}
        </div>
        <h1 className="text-xl font-bold">
          {suspended ? t("suspended.title") : t("pending.title")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
          {suspended ? t("suspended.body") : t("pending.body")}
        </p>
        <p className="mt-3 text-xs" style={{ color: "var(--muted)" }} dir="ltr">
          {email}
        </p>

        <button
          onClick={logout}
          className="mt-6 flex h-11 w-full items-center justify-center gap-2 rounded-xl font-semibold"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        >
          <LogOut className="h-5 w-5" />
          {t("common.logout")}
        </button>
      </div>
    </div>
  );
}
