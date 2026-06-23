"use client";

import { useRouter } from "next/navigation";
import { Settings, ShieldCheck, Bookmark, LogOut } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { api } from "@/lib/client/api";
import { avatarColor, displayNameFor } from "@/lib/utils";

// The profile menu — opened by tapping the avatar in the header. A WhatsApp-style
// account card on top, then quick routes: personal area (settings), the admin
// dashboard (admins only), saved messages, and log out.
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

  async function logout() {
    try {
      await api.logout();
    } finally {
      router.replace("/login");
    }
  }

  function go(path: string) {
    onClose();
    router.push(path);
  }

  return (
    <BottomSheet onClose={onClose}>
      {/* Account card */}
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
            label={t("common.logout")}
            danger
            onClick={logout}
          />
        </li>
      </ul>
    </BottomSheet>
  );
}
