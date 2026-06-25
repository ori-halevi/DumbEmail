"use client";

import { Check } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { useT } from "@/components/prefs/PrefsProvider";
import type { SessionAccountDTO } from "@/lib/api/dto";
import { avatarColor, displayNameFor } from "@/lib/utils";

// One account in the multi-account switcher: avatar, name/email, and a trailing
// hint — a "pending/suspended" tag for non-active accounts, an unread badge when
// there's new mail, and a check on the currently-active account. Tapping a
// non-active account switches to it. Shared by the profile menu and the
// pending/suspended screen.
export function AccountRow({
  account,
  active,
  disabled,
  onClick,
}: {
  account: SessionAccountDTO;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const name = displayNameFor(account.displayName, account.email);

  // Only non-approved accounts carry a status tag; an approved one shows nothing.
  const statusLabel =
    account.status === "pending"
      ? t("admin.status.pending")
      : account.status === "suspended"
        ? t("admin.status.suspended")
        : account.status === "error"
          ? t("admin.status.error")
          : null;

  return (
    <button
      onClick={onClick}
      disabled={disabled || active}
      className="flex w-full items-center gap-3 px-4 py-2.5 text-start active:bg-black/5 disabled:active:bg-transparent"
    >
      <Avatar name={name} color={avatarColor(account.email)} email={account.email} size={40} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.9375rem] font-medium">{name}</span>
        <span className="block truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
          {account.email}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {statusLabel ? (
          <span
            className="rounded-full px-2 py-0.5 text-[0.6875rem] font-medium"
            style={{ background: "var(--chat-bg)", color: "var(--muted)", border: "1px solid var(--border)" }}
          >
            {statusLabel}
          </span>
        ) : (
          account.unreadCount > 0 &&
          !active && (
            <span
              className="flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold text-white"
              style={{ background: "var(--accent)" }}
            >
              {account.unreadCount > 99 ? "99+" : account.unreadCount}
            </span>
          )
        )}
        {active && (
          <span className="flex h-5 w-5 items-center justify-center" style={{ color: "var(--accent)" }} aria-label={t("profile.active")}>
            <Check className="h-5 w-5" strokeWidth={3} />
          </span>
        )}
      </span>
    </button>
  );
}
