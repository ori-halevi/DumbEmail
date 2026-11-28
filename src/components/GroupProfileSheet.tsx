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
  Trash2,
  EyeOff,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { AddressDTO, MediaItemDTO, SharedLinkDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { useRouter } from "next/navigation";
import { DRAFT_THREAD, stageNewConversation } from "@/lib/client/pending-new";
import { NameConversation } from "@/components/ui/NameConversation";
import { RenameSheet } from "@/components/RenameSheet";
import { MediaGrid, Section, LoadMore, hostOf } from "@/components/ContactProfileSheet";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { useT } from "@/components/prefs/PrefsProvider";
import { formatListStamp } from "@/lib/client/format";
import { avatarColor, contactMatchesQuery, displayNameFor } from "@/lib/utils";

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
  hiddenFrom,
  muted = false,
  archived = false,
  onClose,
  onRename,
  onMute,
  onArchive,
  onDelete,
}: {
  threadId: string;
  subject: string | null;
  customName?: string | null;
  participants: AddressDTO[];
  accountEmail: string;
  // When you're a blind copy of this thread, the members who can't see you're here.
  // Marks their rows (and tags your own "you" row as hidden). Omit when not hidden.
  hiddenFrom?: AddressDTO[];
  muted?: boolean;
  archived?: boolean;
  onClose: () => void;
  // Persist a user-chosen group alias (local-only). When omitted, the name is
  // read-only (no edit affordance).
  onRename?: (name: string | null) => void;
  // Local-only mute / archive toggles. Omit to hide the affordance.
  onMute?: (value: boolean) => void;
  onArchive?: (value: boolean) => void;
  // Delete the whole group (move your copies to Trash + remove from the app).
  onDelete?: () => void;
}) {
  const t = useT();
  const router = useRouter();
  // The member a new conversation is being named for, with what has been
  // typed so far — Back out of the step keeps it.
  const [naming, setNaming] = useState<
    { address: string; name: string | null; shown: string; subject?: string } | null
  >(null);
  useOnEscape(onClose);
  useBackClose(onClose);
  const [renaming, setRenaming] = useState(false);
  const [tab, setTab] = useState<Tab>("members");
  const [query, setQuery] = useState("");

  // Shared media & links of this thread, loaded once on open (null = loading).
  const [media, setMedia] = useState<MediaItemDTO[] | null>(null);
  const [links, setLinks] = useState<SharedLinkDTO[] | null>(null);
  // A failed media/links load must show a retry, not a false "no media" empty.
  const [mediaError, setMediaError] = useState(false);
  const [mediaRetry, setMediaRetry] = useState(0);
  const [shown, setShown] = useState<Record<Tab, number>>({ members: 9999, media: PAGE, links: PAGE });
  // address → custom alias, so a member who's a renamed contact shows (and is
  // searchable by) the same name as everywhere else. Loaded once on open.
  const [aliasByEmail, setAliasByEmail] = useState<Map<string, string>>(new Map());
  const aliasFor = (email: string): string | null =>
    aliasByEmail.get(email.trim().toLowerCase()) ?? null;

  useEffect(() => {
    let alive = true;
    setMedia(null);
    setLinks(null);
    setMediaError(false);
    api
      .threadMedia(threadId)
      .then((r) => {
        if (!alive) return;
        setMedia(r.media);
        setLinks(r.links);
      })
      .catch(() => {
        if (!alive) return;
        // Flag the failure instead of presenting it as an empty group — the media
        // and links tabs render a retry affordance when this is set.
        setMediaError(true);
      });
    return () => {
      alive = false;
    };
  }, [threadId, mediaRetry]);

  useEffect(() => {
    let alive = true;
    api
      .contacts()
      .then((r) => {
        if (!alive) return;
        const m = new Map<string, string>();
        for (const c of r.contacts) if (c.customName) m.set(c.email.toLowerCase(), c.customName);
        setAliasByEmail(m);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // The real subject is the group's default name; a user alias overrides the
  // headline while the subject stays visible beneath it.
  const realName = subject?.trim() || t("chat.groupChat");
  const title = customName?.trim() || realName;
  const self = accountEmail.trim().toLowerCase();
  // Real, addressable members other than us — these are the rows you can message.
  const members = participants.filter((p) => {
    const a = (p.address ?? "").trim().toLowerCase();
    return a && a !== self;
  });
  const total = members.length + 1; // + you
  // Blind-copy legibility: the addresses that can't see you here. A non-empty set
  // means you're a hidden member, so your own row gets the "hidden" tag too.
  const hiddenSet = new Set((hiddenFrom ?? []).map((a) => (a.address ?? "").trim().toLowerCase()));
  const amHidden = hiddenSet.size > 0;

  const q = query.trim().toLowerCase();
  const shownMembers = q
    ? members.filter((p) => {
        const email = p.address ?? "";
        // Treat the member as a contact so the search matches the alias, the real
        // header name, AND the address — consistent with every other picker.
        return contactMatchesQuery(
          { name: displayNameFor(p.name, email), customName: aliasFor(email), email },
          q,
        );
      })
    : members;
  // A search box is only worth its space once the roster is long enough to scroll.
  const showSearch = members.length > 6;

  const limit = shown[tab];
  const more = (key: Tab) => setShown((s) => ({ ...s, [key]: s[key] + PAGE }));

  const tabs: { key: Tab; label: string; count: number | null }[] = [
    { key: "members", label: t("group.members"), count: total },
    { key: "media", label: t("contact.tab.media"), count: media?.length ?? null },
    { key: "links", label: t("contact.tab.links"), count: links?.length ?? null },
  ];

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      {/* Top bar */}
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("group.detailsTitle")}</span>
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
            <div className="-mt-1 text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
              {t("rename.original")}: {realName}
            </div>
          )}
          <div className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {t("group.participants", { count: total })}
          </div>

          {/* Local-only actions: mute (silence) + archive (hide from list). */}
          {(onMute || onArchive) && (
            <div className="mt-2 flex items-center gap-2">
              {onMute && (
                <ActionPill
                  active={muted}
                  onClick={() => onMute(!muted)}
                  icon={muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                  label={muted ? t("group.unmute") : t("group.mute")}
                />
              )}
              {onArchive && (
                <ActionPill
                  active={archived}
                  onClick={() => onArchive(!archived)}
                  icon={<Archive className="h-4 w-4" />}
                  label={archived ? t("group.unarchive") : t("group.archive")}
                />
              )}
            </div>
          )}

          {/* Destructive, kept apart from the toggles above. */}
          {onDelete && (
            <button
              onClick={onDelete}
              className="mt-1 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.75rem] font-medium active:scale-95"
              style={{ color: "#dc2626", background: "var(--chat-bg)", border: "1px solid var(--border)" }}
            >
              <Trash2 className="h-4 w-4" />
              {t("chats.menu.deleteGroup")}
            </button>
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
                className="flex flex-1 items-center justify-center gap-1.5 py-2.5 text-[0.8125rem] font-medium"
                style={{
                  color: active ? "var(--accent)" : "var(--muted)",
                  borderBottom: `2px solid ${active ? "var(--accent)" : "transparent"}`,
                }}
              >
                {tb.label}
                {tb.count != null && tb.count > 0 && (
                  <span
                    className="rounded-full px-1.5 text-[0.6875rem]"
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
                  placeholder={t("group.searchMember")}
                  dir="auto"
                  className="w-full bg-transparent text-sm outline-none"
                />
                {query && (
                  <button onClick={() => setQuery("")} aria-label={t("group.clearSearch")}>
                    <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
                  </button>
                )}
              </div>
            )}

            <ul>
              {/* You — your own row isn't a message target (hidden while searching). */}
              {!q && (
                <li className="flex items-center gap-3 rounded-lg px-3 py-2.5">
                  <Avatar name={t("group.you")} color={avatarColor(accountEmail)} email={accountEmail} size={42} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[0.875rem] font-medium">
                      <span className="truncate">{t("group.you")}</span>
                      {amHidden && (
                        <span
                          className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[0.65625rem] font-medium"
                          style={{ background: "#fef3c7", color: "#92400e" }}
                        >
                          <EyeOff className="h-3 w-3" /> {t("group.youHidden")}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[0.75rem]" dir="ltr" style={{ color: "var(--muted)" }}>
                      {accountEmail}
                    </div>
                  </div>
                </li>
              )}

              {shownMembers.map((p, i) => {
                const email = p.address ?? "";
                const real = displayNameFor(p.name, email);
                const alias = aliasFor(email);
                const shownName = alias || real;
                // This member is one of the people who can't see you're in the thread.
                const isHidden = hiddenSet.has(email.trim().toLowerCase());
                return (
                  <li key={email || i}>
                    <button
                      onClick={() => setNaming({ address: email, name: p.name, shown: shownName })}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start active:bg-black/5"
                      aria-label={t("group.messageMember", { name: shownName })}
                    >
                      <div className="relative shrink-0">
                        <Avatar name={shownName} color={avatarColor(email)} email={email} size={42} />
                        {isHidden && (
                          <span
                            className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full"
                            style={{ background: "#f59e0b", color: "#fff", border: "1.5px solid var(--chat-panel)" }}
                            aria-hidden
                          >
                            <EyeOff className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[0.875rem] font-medium" dir="auto">
                          {shownName}
                        </div>
                        {/* When an alias hides the real identity, keep it visible
                            (small): the real name, else the address. */}
                        {alias ? (
                          <div className="truncate text-[0.75rem]" dir="auto" style={{ color: "var(--muted)" }}>
                            {real} · {email}
                          </div>
                        ) : (
                          <div className="truncate text-[0.75rem]" dir="ltr" style={{ color: "var(--muted)" }}>
                            {email}
                          </div>
                        )}
                        {isHidden && (
                          <div
                            className="mt-0.5 flex items-center gap-1 text-[0.6875rem] font-medium"
                            style={{ color: "#b45309" }}
                            dir="auto"
                          >
                            <EyeOff className="h-3 w-3 shrink-0" /> {t("group.cantSeeYou")}
                          </div>
                        )}
                      </div>
                      <span
                        className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[0.75rem] font-medium"
                        style={{ color: "var(--accent)", background: "var(--chat-bg)" }}
                      >
                        <MessageSquare className="h-3.5 w-3.5" /> {t("group.message")}
                      </span>
                    </button>
                  </li>
                );
              })}

              {q && shownMembers.length === 0 && (
                <li className="px-3 py-6 text-center text-sm" style={{ color: "var(--muted)" }}>
                  {t("group.noMemberMatch")}
                </li>
              )}
            </ul>
          </div>
        )}

        {/* Media */}
        {tab === "media" && (
          <div className="p-3">
            {mediaError ? (
              <div className="flex flex-col items-center gap-2 py-10 text-sm" style={{ color: "var(--muted)" }}>
                <span>{t("common.loadFailed")}</span>
                <button
                  onClick={() => setMediaRetry((k) => k + 1)}
                  className="rounded-lg px-3 py-1.5 text-sm font-medium"
                  style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
                >
                  {t("common.retry")}
                </button>
              </div>
            ) : (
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
            )}
          </div>
        )}

        {/* Links */}
        {tab === "links" && (
          <div className="p-3">
            {mediaError ? (
              <div className="flex flex-col items-center gap-2 py-10 text-sm" style={{ color: "var(--muted)" }}>
                <span>{t("common.loadFailed")}</span>
                <button
                  onClick={() => setMediaRetry((k) => k + 1)}
                  className="rounded-lg px-3 py-1.5 text-sm font-medium"
                  style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
                >
                  {t("common.retry")}
                </button>
              </div>
            ) : (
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
                        <div className="truncate text-[0.8125rem] font-medium" style={{ color: "var(--accent)" }}>
                          {hostOf(l.url)}
                        </div>
                        <div className="truncate text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                          {l.url}
                        </div>
                      </div>
                      <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                        {formatListStamp(l.date)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              <LoadMore list={links} limit={limit} onMore={() => more("links")} label={t("common.loadMore")} />
            </Section>
            )}
          </div>
        )}
      </div>

      {naming && (
        <NameConversation
          value={naming.subject ?? ""}
          onChange={(next) => setNaming((cur) => (cur ? { ...cur, subject: next } : cur))}
          who={naming.shown}
          isGroup={false}
          onBack={() => setNaming(null)}
          onDone={() => {
            const subject = (naming.subject ?? "").trim();
            // No contact row of its own until the first message is sent, which
            // is what the "new" placeholder in the route stands for.
            stageNewConversation(DRAFT_THREAD, {
              to: [{ address: naming.address, name: naming.name }],
              subject,
              title: naming.shown,
            });
            router.push(`/chats/${DRAFT_THREAD}/${DRAFT_THREAD}`);
          }}
        />
      )}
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
      className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.75rem] font-medium active:scale-95"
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
