"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Bookmark, PanelLeftOpen, Users } from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, GroupThreadDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { getInbox, saveInbox } from "@/lib/client/snapshot";
import { onUnreadChanged } from "@/lib/client/unread-events";
import { useT } from "@/components/prefs/PrefsProvider";

// The collapsed leading pane of the desktop shell: a narrow column of contact
// avatars, shown once a conversation is open so the full list (with its tabs,
// search, folders and compose) gives way to a compact switcher. Clicking an
// avatar is the same route navigation as the full list — the shell re-derives the
// panes from the new URL. Reusing the snapshot + api layer keeps it in step with
// the full list; the two are mount-exclusive so there's only ever one live fetch.

type RailItem = {
  key: string;
  href: string;
  contactId: string; // matched against the open contact for the active highlight
  name: string;
  unread: number;
  pinned: boolean;
  lastMessageAt: number | null;
  kind: "self" | "contact" | "group";
  color?: string;
  email?: string;
};

export function ContactsRail({
  accountEmail,
  selectedContactId,
  onExpand,
}: {
  accountEmail: string;
  selectedContactId?: string;
  // Desktop shell: when given, the top button expands the rail back to the full
  // list in place (toggling the persisted layout) instead of navigating to /chats.
  onExpand?: () => void;
}) {
  const t = useT();
  const selfLc = accountEmail.trim().toLowerCase();
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);

  // Paint the persisted snapshot instantly, then reconcile with the server. No
  // sync here — the full list / open chat already drives polling.
  useEffect(() => {
    let alive = true;
    const snap = getInbox(accountEmail);
    if (snap) {
      setContacts(snap.contacts);
      setGroups(snap.groups);
    }
    (async () => {
      try {
        const [{ contacts }, { groups }] = await Promise.all([api.contacts(), api.groups()]);
        if (!alive) return;
        setContacts(contacts);
        setGroups(groups);
        saveInbox(accountEmail, contacts, groups);
      } catch {
        /* keep the snapshot on screen; the full list reconciles on its own */
      }
    })();
    return () => {
      alive = false;
    };
  }, [accountEmail]);

  // Repaint a contact's badge the moment the open chat marks one of its topics read
  // (this rail stays mounted beside the conversation on desktop).
  useEffect(
    () =>
      onUnreadChanged((c) => {
        setContacts((prev) =>
          prev.map((ct) => (ct.id === c.contactId ? { ...ct, unreadCount: c.contactUnread } : ct)),
        );
        setGroups((prev) =>
          prev.map((g) => (g.threadId === c.threadId ? { ...g, unreadCount: c.threadUnread } : g)),
        );
      }),
    [],
  );

  const items = useMemo<RailItem[]>(() => {
    const now = Date.now();
    const self = contacts.find((c) => c.email.toLowerCase() === selfLc) ?? null;

    const direct: RailItem[] = contacts
      .filter(
        (c) =>
          c.hasDirect &&
          c.inInbox &&
          !(c.snoozedUntil != null && c.snoozedUntil > now) &&
          c.email.toLowerCase() !== selfLc,
      )
      .map((c) => ({
        key: c.id,
        href: `/chats/${c.id}`,
        contactId: c.id,
        name: c.customName || c.name,
        unread: c.unreadCount,
        pinned: c.pinned,
        lastMessageAt: c.lastMessageAt,
        kind: "contact" as const,
        color: c.avatarColor,
        email: c.email,
      }));

    const groupItems: RailItem[] = groups
      .filter((g) => g.inInbox)
      .map((g) => ({
        key: g.threadId,
        href: `/chats/${g.contactId}/${g.threadId}?g=1`,
        contactId: g.contactId,
        name: g.customName || g.subject || t("common.noSubject"),
        unread: g.unreadCount,
        pinned: false,
        lastMessageAt: g.lastMessageAt,
        kind: "group" as const,
      }));

    const rest = [...direct, ...groupItems].sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0),
    );

    const out: RailItem[] = [];
    if (self) {
      out.push({
        key: "self",
        href: `/chats/${self.id}`,
        contactId: self.id,
        name: t("savedMessages.title"),
        unread: self.unreadCount,
        pinned: true,
        lastMessageAt: self.lastMessageAt,
        kind: "self",
      });
    }
    return out.concat(rest);
  }, [contacts, groups, selfLc, t]);

  return (
    <nav
      className="scroll-area flex h-full w-full flex-col items-center gap-1 overflow-y-auto py-2"
      style={{ background: "var(--chat-panel)" }}
      aria-label={t("desktop.allChats")}
    >
      {/* Expand back to the full list (search / tabs / folders / compose live
          there). In the shell this folds the column open in place; without an
          onExpand handler it falls back to navigating to the full-list route. */}
      {onExpand ? (
        <button
          onClick={onExpand}
          title={t("desktop.expandList")}
          aria-label={t("desktop.expandList")}
          className="mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-black/5"
          style={{ color: "var(--muted)" }}
        >
          <PanelLeftOpen className="h-5 w-5" />
        </button>
      ) : (
        <Link
          href="/chats"
          title={t("desktop.allChats")}
          aria-label={t("desktop.allChats")}
          className="mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-black/5"
          style={{ color: "var(--muted)" }}
        >
          <PanelLeftOpen className="h-5 w-5" />
        </Link>
      )}

      {items.map((it) => {
        const active = it.contactId === selectedContactId;
        return (
          <Link
            key={it.key}
            href={it.href}
            title={it.name}
            aria-label={it.name}
            aria-current={active ? "true" : undefined}
            className="relative flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full transition-transform active:scale-95"
            style={
              active
                ? { boxShadow: "0 0 0 2px var(--chat-panel), 0 0 0 4px var(--accent)" }
                : undefined
            }
          >
            {it.kind === "self" ? (
              <span
                className="flex h-[46px] w-[46px] items-center justify-center rounded-full"
                style={{ background: "var(--accent)", color: "#fff" }}
              >
                <Bookmark className="h-5 w-5" />
              </span>
            ) : it.kind === "group" ? (
              <span
                className="flex h-[46px] w-[46px] items-center justify-center rounded-full"
                style={{ background: "var(--chat-bg)", color: "var(--accent)" }}
              >
                <Users className="h-5 w-5" />
              </span>
            ) : (
              <Avatar name={it.name} color={it.color ?? "#888"} email={it.email} size={46} />
            )}
            {it.unread > 0 && (
              <span
                className="absolute -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[0.625rem] font-bold text-white"
                style={{ background: "var(--accent)", insetInlineEnd: 0 }}
              >
                {it.unread > 99 ? "99+" : it.unread}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
