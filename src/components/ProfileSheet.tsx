"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Settings, ShieldCheck, Star, LogOut, Plus, Globe, Check } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { AccountRow } from "@/components/AccountRow";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { Flag } from "@/components/ui/Flag";
import { LogoutDialog } from "@/components/LogoutDialog";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { clearSnapshots, readAccountsCache, saveAccountsCache } from "@/lib/client/snapshot";
import type { SessionAccountDTO } from "@/lib/api/dto";
import type { LangPref } from "@/lib/prefs/prefs";
import { avatarColor, displayNameFor } from "@/lib/utils";

const LANGS: LangPref[] = ["system", "he", "en"];

// A leading flag per language (null → globe for "system").
const LANG_FLAG: Record<LangPref, "il" | "us" | null> = {
  system: null,
  he: "il",
  en: "us",
};

// The profile menu — opened by tapping the avatar in the header. A WhatsApp-style
// account card on top, then the multi-account switcher (all logged-in accounts +
// "add account"), then quick routes and log-out.
export function ProfileSheet({
  email,
  displayName,
  isAdmin,
  onClose,
  onOpenStarred,
}: {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  onClose: () => void;
  onOpenStarred: () => void;
}) {
  const router = useRouter();
  const { t, prefs, setLang } = usePrefs();
  const name = displayNameFor(displayName, email);

  // All logged-in accounts (for the switcher). Seeded synchronously from the
  // device-level cache (or, first time, just the active account built from props)
  // so the rows paint on open at their final height — no pop-in shift that moves
  // the buttons below under the user's thumb. `api.me()` then refreshes in place.
  const [accounts, setAccounts] = useState<SessionAccountDTO[]>(() => {
    const cached = readAccountsCache();
    if (cached) return cached.accounts;
    return [{ id: email, email, displayName, status: "approved", unreadCount: 0 }];
  });
  const [activeId, setActiveId] = useState<string | null>(() => readAccountsCache()?.activeId ?? email);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Opens the log-out dialog (log out only vs. erase everything / right to be
  // forgotten). Scoped to the active account.
  const [logoutOpen, setLogoutOpen] = useState(false);
  // Quick language switcher — moved here from the header so the app name there
  // isn't crowded. Opens a small nested sheet with the three choices.
  const [langOpen, setLangOpen] = useState(false);

  // Warm the dynamic destinations the moment the menu opens, so tapping a row
  // navigates into an already-fetched route instead of paying a cold
  // `force-dynamic` server round-trip (during which the user was left staring at
  // the bare chats list before the target finally appeared).
  useEffect(() => {
    router.prefetch("/settings");
    router.prefetch("/login?add=1");
    if (isAdmin) router.prefetch("/admin");
  }, [router, isAdmin]);

  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((r) => {
        if (!alive) return;
        if (r.accounts?.length) setAccounts(r.accounts);
        if (r.activeId) setActiveId(r.activeId);
        // Cache for the next open so the rows are right from the first frame.
        if (r.accounts?.length) saveAccountsCache(r.accounts, r.activeId ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function switchTo(id: string) {
    if (busy || id === activeId) return;
    setBusy(true);
    setErr(null);
    try {
      await api.switchAccount(id);
      // Drop the previous account's cached snapshots + page shells before the
      // reboot, so a shared device never flashes the prior user's chats.
      clearSnapshots();
      // Hard navigation: re-boots the app (and prefs/theme) for the new account.
      window.location.assign("/chats");
    } catch {
      setErr(t("profile.switchFailed"));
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

  // Navigate WITHOUT closing the sheet first: closing re-renders the bare chats
  // list underneath, which then flashes for the whole navigation before the
  // target paints. Leaving the sheet up keeps it covering chats until the route
  // change unmounts the whole screen straight into the destination.
  function addAccount() {
    router.push("/login?add=1");
  }

  function go(path: string) {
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
          <div className="truncate text-[1.0625rem] font-bold">{name}</div>
          <div className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="ltr">
            {email}
          </div>
        </div>
      </div>

      <div style={{ borderTop: "1px solid var(--border)" }} />

      {/* Account switcher */}
      <div className="px-4 pb-1 pt-2 text-[0.75rem] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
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

      {err && (
        <div className="mx-4 mb-2 rounded-lg px-3 py-2 text-sm" style={{ background: "#fee2e2", color: "#b91c1c" }}>
          {err}
        </div>
      )}

      <div style={{ borderTop: "1px solid var(--border)" }} />

      <ul className="py-1">
        <li>
          <SheetRow
            icon={
              LANG_FLAG[prefs.lang] ? (
                <Flag code={LANG_FLAG[prefs.lang]!} className="h-[18px] w-6" />
              ) : (
                <Globe className="h-5 w-5" />
              )
            }
            label={t("settings.language")}
            sub={t(`lang.${prefs.lang}`)}
            onClick={() => setLangOpen(true)}
          />
        </li>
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
            icon={<Star className="h-5 w-5" />}
            label={t("profile.starredMessages")}
            onClick={() => {
              onClose();
              onOpenStarred();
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
    {langOpen && (
      <BottomSheet onClose={() => setLangOpen(false)} title={t("settings.language")}>
        <ul className="mx-3 mb-2 overflow-hidden rounded-2xl" style={{ background: "var(--chat-bg)" }}>
          {LANGS.map((l, i) => {
            const selected = prefs.lang === l;
            const flag = LANG_FLAG[l];
            return (
              <li key={l} style={i > 0 ? { borderTop: "1px solid var(--border)" } : undefined}>
                <SheetRow
                  icon={
                    flag ? (
                      <Flag code={flag} className="h-[18px] w-6" />
                    ) : (
                      <Globe className="h-5 w-5" style={{ color: "var(--muted)" }} />
                    )
                  }
                  label={t(`lang.${l}`)}
                  trailing={
                    selected ? (
                      <Check className="h-5 w-5" style={{ color: "var(--accent)" }} />
                    ) : undefined
                  }
                  onClick={() => {
                    setLang(l);
                    setLangOpen(false);
                  }}
                />
              </li>
            );
          })}
        </ul>
      </BottomSheet>
    )}
    {logoutOpen && (
      <LogoutDialog email={email} onClose={() => setLogoutOpen(false)} />
    )}
    </>
  );
}
