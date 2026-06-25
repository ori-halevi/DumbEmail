"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Hourglass, Ban, LogOut, Plus } from "lucide-react";
import { api } from "@/lib/client/api";
import { clearSnapshots } from "@/lib/client/snapshot";
import { useT } from "@/components/prefs/PrefsProvider";
import { AccountRow } from "@/components/AccountRow";
import { SheetRow } from "@/components/ui/BottomSheet";
import type { SessionAccountDTO } from "@/lib/api/dto";

// Shown instead of the app when the logged-in account isn't 'active' yet — i.e.
// awaiting the operator's approval, or suspended. The session is real (creds were
// verified), the data routes are just gated until an admin flips the status.
// While waiting, the user can still switch to another connected account or add a
// new one — so a blocked account never traps them out of the app.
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

  // The user's other logged-in accounts (to switch to while this one waits).
  const [accounts, setAccounts] = useState<SessionAccountDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((r) => {
        if (!alive) return;
        if (r.accounts?.length) setAccounts(r.accounts);
        if (r.activeId) setActiveId(r.activeId);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function switchTo(id: string) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.switchAccount(id);
      clearSnapshots();
      window.location.assign("/chats");
    } catch {
      setErr(t("profile.switchFailed"));
      setBusy(false);
    }
  }

  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      // Log out only this (blocked) account; if another remains, land on it.
      const r = await api.logout(false);
      clearSnapshots();
      if (r.active) window.location.assign("/chats");
      else router.replace("/login");
    } catch {
      router.replace("/login");
    }
  }

  const others = accounts.filter((a) => a.id !== activeId);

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

        {/* Switch to another connected account, or add one — while you wait. */}
        <div className="-mx-6 mt-5" style={{ borderTop: "1px solid var(--border)" }}>
          {others.length > 0 && (
            <>
              <div
                className="px-4 pb-1 pt-3 text-start text-[0.75rem] font-semibold uppercase tracking-wide"
                style={{ color: "var(--muted)" }}
              >
                {t("profile.accounts")}
              </div>
              <ul className="pb-1">
                {others.map((a) => (
                  <li key={a.id}>
                    <AccountRow
                      account={a}
                      active={false}
                      disabled={busy}
                      onClick={() => switchTo(a.id)}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
          <SheetRow
            icon={<Plus className="h-5 w-5" />}
            label={t("profile.addAccount")}
            onClick={() => router.push("/login?add=1")}
          />
        </div>

        {err && (
          <div className="mt-3 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
            {err}
          </div>
        )}

        <button
          onClick={logout}
          disabled={busy}
          className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl font-semibold disabled:opacity-60"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        >
          <LogOut className="h-5 w-5" />
          {t("common.logout")}
        </button>
      </div>
    </div>
  );
}
