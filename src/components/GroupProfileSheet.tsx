"use client";

import { useEffect, useState } from "react";
import {
  X,
  Users,
  MessageSquare,
  Pencil,
  Search,
  Image as ImageIcon,
  Link2,
  Bell,
  BellOff,
  Archive,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { AddressDTO, MediaItemDTO, SharedLinkDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { ComposeSheet } from "@/components/ComposeSheet";
import { RenameSheet } from "@/components/RenameSheet";
import { MediaGrid, Section, LoadMore, hostOf } from "@/components/ContactProfileSheet";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { useT } from "@/components/prefs/PrefsProvider";
import { formatListStamp } from "@/lib/client/format";
import { avatarColor, displayNameFor } from "@/lib/utils";

type Tab = "members" | "media" | "links";
const PAGE = 18;

// The group's "profile" — a full-screen card mirroring the contact profile, with
// the full member roster front and centre. This is the home for the member list,
// which is exactly why the recipient ("אל:") bar in the chat can stay lean: you
// browse and reach people here, you only prune recipients there.
//
// Tapping a member opens a fresh 1:1 with them (compose the first message → land
// in the new chat). Shared media & links are scoped to THIS thread. Mute/archive
// are local-only (the 🟡 layer) — nothing is ever signalled to the group.
export function GroupProfileSheet({
  threadId,
  subject,
  customName,
  participants,
  accountEmail,
  muted = false,
  archived = false,
  onClose,
  onRename,
  onMute,
  onArchive,
}: {
  threadId: string;
  subject: string | null;
  customName?: string | null;
  participants: AddressDTO[];
  accountEmail: string;
  muted?: boolean;
  archived?: boolean;
  onClose: () => void;
  // Persist a user-chosen group alias (local-only). When omitted, the name is
  // read-only (no edit affordance).
  onRename?: (name: string | null) => void;
  // Local-only mute / archive toggles. Omit to hide the affordance.
  onMute?: (value: boolean) => void;
  onArchive?: (value: boolean) => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  // The member we're about to open a 1:1 with (drives the compose sheet). null =
  // closed. We never offer to "message" yourself.
  const [messaging, setMessaging] = useState<{ address: string; name: string | null } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [tab, setTab] = useState<Tab>("members");
  const [query, setQuery] = useState("");

  // Shared media & links of this thread, loaded once on open (null = loading).
  const [media, setMedia] = useState<MediaItemDTO[] | null>(null);
  const [links, setLinks] = useState<SharedLinkDTO[] | null>(null);
  const [shown, setShown] = useState<Record<Tab, number>>({ members: 9999, media: PAGE, links: PAGE });

  useEffect(() => {
    let alive = true;
    api
      .threadMedia(threadId)
      .then((r) => {
        if (!alive) return;
        setMedia(r.media);
        setLinks(r.links);
      })
      .catch(() => {
        if (!alive) return;
        setMedia([]);
        setLinks([]);
      });
    return () => {
      alive = false;
    };
  }, [threadId]);

  // The real subject is the group's default name; a user alias overrides the
  // headline while the subject stays visible beneath it.
  const realName = subject?.trim() || "שיחה קבוצתית";
  const title = customName?.trim() || realName;
  const self = accountEmail.trim().toLowerCase();
  // Real, addressable members other than us — these are the rows you can message.
  const members = participants.filter((p) => {
    const a = (p.address ?? "").trim().toLowerCase();
    return a && a !== self;
  });
  const total = members.length + 1; // + you

  const q = query.trim().toLowerCase();
  const shownMembers = q
    ? members.filter((p) => {
        const email = (p.address ?? "").toLowerCase();
        const name = displayNameFor(p.name, p.address ?? "").toLowerCase();
        return email.includes(q) || name.includes(q);
      })
    : members;
  // A search box is only worth its space once the roster is long enough to scroll.
  const showSearch = members.length > 6;

  const limit = shown[tab];
  const more = (key: Tab) => setShown((s) => ({ ...s, [key]: s[key] + PAGE }));

  const tabs: { key: Tab; label: string; count: number | null }[] = [
    { key: "members", label: "חברים", count: total },
    { key: "media", label: t("contact.tab.media"), count: media?.length ?? null },
    { key: "links", label: t("contact.tab.links"), count: links?.length ?? null },
  ];

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      {/* Top bar */}
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label="סגירה">
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">פרטי הקבוצה</span>
      </div>

      <div className="scroll-area flex-1 overflow-y-auto">
        {/* Profile card */}
        <div className="flex flex-col items-center gap-2 px-6 py-6 text-center">
          <div
            className="flex items-center justify-center rounded-full text-white"
            style={{ width: 84, height: 84, background: "var(--accent)" }}
            aria-hidden
          >
            <Users className="h-10 w-10" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-lg font-semibold" dir="auto">
              {title}
            </span>
            {onRename && (
              <button
                onClick={() => setRenaming(true)}
                className="flex h-7 w-7 items-center justify-center rounded-full active:bg-black/10"
                style={{ color: "var(--muted)" }}
                aria-label={t("rename.groupTitle")}
                title={t("rename.groupTitle")}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {/* Keep the real subject visible (small, muted) whenever an alias hides it. */}
          {customName?.trim() && (
            <div className="-mt-1 text-[12px]" style={{ color: "var(--muted)" }} dir="auto">
              {t("rename.original")}: {realName}
            </div>
          )}
          <div className="text-[12px]" style={{ color: "var(--muted)" }}>
            {total} משתתפים
          </div>

          {/* Local-only actions: mute (silence) + archive (hide from list). */}
          {(onMute || onArchive) && (
            <div className="mt-2 flex items-center gap-2">
              {onMute && (
                <ActionPill
                  active={muted}
                  onClick={() => onMute(!muted)}
                  icon={muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                  label={muted ? "בטל השתקה" : "השתקה"}
                />
              )}
              {onArchive && (
                <ActionPill
                  active={archived}
                  onClick={() => onArchive(!archived)}
                  icon={<Archive className="h-4 w-4" />}
                  label={archived ? "הוצא מארכיון" : "העבר לארכיון"}
                />
              )}
            </div>
          )}
        </div>

        {/* Tabs */}
        <div
          className="sticky top-0 z-10 flex px-2"
          style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}
        >
          {tabs.map((tb) => {
            const active = tab === tb.key;
            return (
              <button
                key={tb.key}
                onClick={() => setTab(tb.key)}
                className="flex flex-1 items-center justify-center gap-1.5 py-2.5 text-[13px] font-medium"
                style={{
                  color: active ? "var(--accent)" : "var(--muted)",
                  borderBottom: `2px solid ${active ? "var(--accent)" : "transparent"}`,
                }}
              >
                {tb.label}
                {tb.count != null && tb.count > 0 && (
                  <span
                    className="rounded-full px-1.5 text-[11px]"
                    style={{ background: "var(--chat-bg)", color: "var(--muted)" }}
                  >
                    {tb.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Members */}
        {tab === "members" && (
          <div className="p-2">
            {showSearch && (
              <div
                className="mx-1 mb-2 mt-1 flex items-center gap-2 rounded-lg px-3 py-2"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
              >
                <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="חיפוש חבר…"
                  dir="auto"
                  className="w-full bg-transparent text-sm outline-none"
                />
                {query && (
                  <button onClick={() => setQuery("")} aria-label="נקה חיפוש">
                    <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
                  </button>
                )}
              </div>
            )}

            <ul>
              {/* You — your own row isn't a message target (hidden while searching). */}
              {!q && (
                <li className="flex items-center gap-3 rounded-lg px-3 py-2.5">
                  <Avatar name="אתה" color={avatarColor(accountEmail)} email={accountEmail} size={42} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium">אתה</div>
                    <div className="truncate text-[12px]" dir="ltr" style={{ color: "var(--muted)" }}>
                      {accountEmail}
                    </div>
                  </div>
                </li>
              )}

              {shownMembers.map((p, i) => {
                const email = p.address ?? "";
                const name = displayNameFor(p.name, email);
                return (
                  <li key={email || i}>
                    <button
                      onClick={() => setMessaging({ address: email, name: p.name })}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start active:bg-black/5"
                      aria-label={`שלח הודעה ל${name}`}
                    >
                      <Avatar name={name} color={avatarColor(email)} email={email} size={42} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium" dir="auto">
                          {name}
                        </div>
                        <div className="truncate text-[12px]" dir="ltr" style={{ color: "var(--muted)" }}>
                          {email}
                        </div>
                      </div>
                      <span
                        className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium"
                        style={{ color: "var(--accent)", background: "var(--chat-bg)" }}
                      >
                        <MessageSquare className="h-3.5 w-3.5" /> הודעה
                      </span>
                    </button>
                  </li>
                );
              })}

              {q && shownMembers.length === 0 && (
                <li className="px-3 py-6 text-center text-sm" style={{ color: "var(--muted)" }}>
                  לא נמצא חבר תואם
                </li>
              )}
            </ul>
          </div>
        )}

        {/* Media */}
        {tab === "media" && (
          <div className="p-3">
            <Section
              loading={media === null}
              empty={!!media && media.length === 0}
              emptyIcon={<ImageIcon className="h-10 w-10" />}
              emptyText={t("threads.noMedia")}
            >
              <MediaGrid
                items={(media ?? []).slice(0, limit)}
                imageAlt={t("threads.image")}
                fileAlt={t("threads.file")}
              />
              <LoadMore list={media} limit={limit} onMore={() => more("media")} label={t("common.loadMore")} />
            </Section>
          </div>
        )}

        {/* Links */}
        {tab === "links" && (
          <div className="p-3">
            <Section
              loading={links === null}
              empty={!!links && links.length === 0}
              emptyIcon={<Link2 className="h-10 w-10" />}
              emptyText={t("contact.noLinks")}
            >
              <ul className="flex flex-col gap-1.5">
                {(links ?? []).slice(0, limit).map((l, i) => (
                  <li key={`${l.messageId}-${i}`}>
                    <a
                      href={l.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5"
                      style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
                    >
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                        style={{ background: "var(--chat-panel)" }}
                      >
                        <Link2 className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      </div>
                      <div className="min-w-0 flex-1" dir="ltr">
                        <div className="truncate text-[13px] font-medium" style={{ color: "var(--accent)" }}>
                          {hostOf(l.url)}
                        </div>
                        <div className="truncate text-[11px]" style={{ color: "var(--muted)" }}>
                          {l.url}
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px]" style={{ color: "var(--muted)" }}>
                        {formatListStamp(l.date)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              <LoadMore list={links} limit={limit} onMore={() => more("links")} label={t("common.loadMore")} />
            </Section>
          </div>
        )}
      </div>

      {messaging && <ComposeSheet to={messaging} onClose={() => setMessaging(null)} />}
      {renaming && onRename && (
        <RenameSheet
          title={t("rename.groupTitle")}
          original={realName}
          current={customName ?? null}
          onSave={onRename}
          onClose={() => setRenaming(false)}
        />
      )}
    </div>
  );
}

// A small pill toggle for a local-only group action (mute / archive). Filled when
// the state is on.
function ActionPill({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium active:scale-95"
      style={{
        background: active ? "var(--accent)" : "var(--chat-bg)",
        color: active ? "#fff" : "var(--accent)",
        border: "1px solid var(--border)",
      }}
    >
      {icon}
      {label}
    </button>
  );
}
