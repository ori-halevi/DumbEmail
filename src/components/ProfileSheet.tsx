"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Settings, ShieldCheck, Bookmark, LogOut, Plus } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { AccountRow } from "@/components/AccountRow";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { LogoutDialog } from "@/components/LogoutDialog";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { clearSnapshots } from "@/lib/client/snapshot";
import type { SessionAccountDTO } from "@/lib/api/dto";
import { avatarColor, displayNameFor } from "@/lib/utils";

// The profile menu — opened by tapping the avatar in the header. A WhatsApp-style
// account card on top, then the multi-account switcher (all logged-in accounts +
// "add account"), then quick routes and log-out.
export function ProfileSheet({
  email,
  displayName,
  isAdmin,
  onClose,
  onOpenSaved,
}: {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  onClose: () => void;
  onOpenSaved: () => void;
}) {
  const router = useRouter();
  const { t } = usePrefs();
  const name = displayNameFor(displayName, email);

  // All logged-in accounts (for the switcher). Fetched on open so the unread
  // badges are fresh. Falls back to just the active one if the call fails.
  const [accounts, setAccounts] = useState<SessionAccountDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Opens the log-out dialog (log out only vs. erase everything / right to be
  // forgotten). Scoped to the active account.
  const [logoutOpen, setLogoutOpen] = useState(false);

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
    if (busy || id === activeId) return;
    setBusy(true);
    try {
      await api.switchAccount(id);
      // Hard navigation: re-boots the app (and prefs/theme) for the new account.
      window.location.assign("/chats");
    } catch {
      setBusy(false);
    }
  }

  async function logout(all: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.logout(all);
      clearSnapshots();
      if (r.active) window.location.assign("/chats");
      else router.replace("/login");
    } catch {
      router.replace("/login");
    }
  }

  function addAccount() {
    onClose();
    router.push("/login?add=1");
  }

  function go(path: string) {
    onClose();
    router.push(path);
  }

  const multiple = accounts.length > 1;

  return (
    <>
    <BottomSheet onClose={onClose}>
      {/* Account card — the active account */}
      <div className="flex items-center gap-3 px-4 pb-3 pt-4">
        <Avatar name={name} color={avatarColor(email)} email={email} size={52} />
        <div className="min-w-0">
          <div className="truncate text-[17px] font-bold">{name}</div>
          <div className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="ltr">
            {email}
          </div>
        </div>
      </div>

      <div style={{ borderTop: "1px solid var(--border)" }} />

      {/* Account switcher */}
      <div className="px-4 pb-1 pt-2 text-[12px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
        {t("profile.accounts")}
      </div>
      <ul className="pb-1">
        {accounts.map((a) => (
          <li key={a.id}>
            <AccountRow
              account={a}
              active={a.id === activeId}
              disabled={busy}
              onClick={() => switchTo(a.id)}
            />
          </li>
        ))}
        <li>
          <SheetRow
            icon={<Plus className="h-5 w-5" />}
            label={t("profile.addAccount")}
            onClick={addAccount}
          />
        </li>
      </ul>

      <div style={{ borderTop: "1px solid var(--border)" }} />

      <ul className="py-1">
        <li>
          <SheetRow
            icon={<Settings className="h-5 w-5" />}
            label={t("profile.personalArea")}
            sub={t("profile.personalAreaDesc")}
            onClick={() => go("/settings")}
          />
        </li>
        {isAdmin && (
          <li>
            <SheetRow
              icon={<ShieldCheck className="h-5 w-5" />}
              label={t("profile.admin")}
              sub={t("profile.adminDesc")}
              onClick={() => go("/admin")}
            />
          </li>
        )}
        <li>
          <SheetRow
            icon={<Bookmark className="h-5 w-5" />}
            label={t("profile.savedMessages")}
            onClick={() => {
              onClose();
              onOpenSaved();
            }}
          />
        </li>
      </ul>

      <div style={{ borderTop: "1px solid var(--border)" }} />

      <ul className="py-1">
        <li>
          <SheetRow
            icon={<LogOut className="h-5 w-5" />}
            label={multiple ? t("profile.logoutCurrent") : t("common.logout")}
            danger
            onClick={() => setLogoutOpen(true)}
          />
        </li>
        {multiple && (
          <li>
            <SheetRow
              icon={<LogOut className="h-5 w-5" />}
              label={t("profile.logoutAll")}
              danger
              onClick={() => logout(true)}
            />
          </li>
        )}
      </ul>
    </BottomSheet>
    {logoutOpen && (
      <LogoutDialog email={email} onClose={() => setLogoutOpen(false)} />
    )}
    </>
  );
}
