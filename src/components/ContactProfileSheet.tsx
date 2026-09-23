"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  X,
  Users,
  Image as ImageIcon,
  File as FileIcon,
  Download,
  Link2,
  Megaphone,
  Bot,
  Loader2,
  Pencil,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, GroupThreadDTO, MediaItemDTO, SharedLinkDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { RenameSheet } from "@/components/RenameSheet";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { formatListStamp } from "@/lib/client/format";
import { useT } from "@/components/prefs/PrefsProvider";

type Tab = "groups" | "media" | "links";
const PAGE = 18;

function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// The "classic contact info" window — a profile card plus groups-in-common,
// shared media and shared links, each paginated so a long history never floods
// the view. Everything here is real, derived from the synced mail.
export function ContactProfileSheet({
  contact,
  onClose,
  onRenamed,
}: {
  contact: ContactDTO;
  onClose: () => void;
  // Notify the parent when the alias changes, so its own copy of the contact
  // (chat header, snapshots) reflects the rename right away.
  onRenamed?: (customName: string | null) => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);

  const [groups, setGroups] = useState<GroupThreadDTO[] | null>(null);
  const [links, setLinks] = useState<SharedLinkDTO[] | null>(null);
  const [media, setMedia] = useState<MediaItemDTO[] | null>(null);
  const [tab, setTab] = useState<Tab>("groups");
  const [shown, setShown] = useState<Record<Tab, number>>({ groups: PAGE, media: PAGE, links: PAGE });
  // The live alias for this contact (seeded from the prop; updated on rename so
  // the card reflects it without waiting for a reload).
  const [alias, setAlias] = useState<string | null>(contact.customName);
  const [renaming, setRenaming] = useState(false);

  async function saveAlias(name: string | null) {
    setAlias(name); // optimistic
    onRenamed?.(name);
    try {
      await api.contactState(contact.id, { customName: name });
    } catch {
      /* best-effort; the next profile load reconciles from the server */
    }
  }

  const displayName = alias || contact.name;

  useEffect(() => {
    let alive = true;
    api
      .contactProfile(contact.id)
      .then((r) => {
        if (!alive) return;
        setGroups(r.groups);
        setLinks(r.links);
      })
      .catch(() => {
        if (!alive) return;
        setGroups([]);
        setLinks([]);
      });
    api
      .media(contact.id)
      .then((r) => alive && setMedia(r.media))
      .catch(() => alive && setMedia([]));
    return () => {
      alive = false;
    };
  }, [contact.id]);

  const tabs: { key: Tab; label: string; count: number | null }[] = [
    { key: "groups", label: t("contact.tab.groups"), count: groups?.length ?? null },
    { key: "media", label: t("contact.tab.media"), count: media?.length ?? null },
    { key: "links", label: t("contact.tab.links"), count: links?.length ?? null },
  ];

  const limit = shown[tab];
  const more = (key: Tab) => setShown((s) => ({ ...s, [key]: s[key] + PAGE }));

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("contact.info")}</span>
      </div>

      <div className="scroll-area flex-1 overflow-y-auto">
        {/* Profile card */}
        <div className="flex flex-col items-center gap-2 px-6 py-6 text-center">
          <Avatar name={displayName} color={contact.avatarColor} email={contact.email} size={84} />
          <div className="flex items-center gap-1.5">
            {contact.senderType === "channel" && (
              <Megaphone className="h-4 w-4" style={{ color: "var(--muted)" }} />
            )}
            {contact.senderType === "bot" && (
              <Bot className="h-4 w-4" style={{ color: "var(--muted)" }} />
            )}
            <span className="text-lg font-semibold" dir="auto">
              {displayName}
            </span>
            <button
              onClick={() => setRenaming(true)}
              className="flex h-7 w-7 items-center justify-center rounded-full active:bg-black/10"
              style={{ color: "var(--muted)" }}
              aria-label={t("rename.contactAction")}
              title={t("rename.contactAction")}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
          {/* Keep the real name visible (small, muted) whenever an alias hides it. */}
          {alias && (
            <div className="-mt-1 text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
              {t("rename.original")}: {contact.name}
            </div>
          )}
          <a
            href={`mailto:${contact.email}`}
            className="text-[0.8125rem]"
            style={{ color: "var(--accent)" }}
            dir="ltr"
          >
            {contact.email}
          </a>
          <div className="mt-1 text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {t("common.messages", { count: contact.messageCount })}
            {contact.lastMessageAt ? ` · ${formatListStamp(contact.lastMessageAt)}` : ""}
          </div>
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

        <div className="p-3">
          {tab === "groups" && (
            <Section
              loading={groups === null}
              empty={!!groups && groups.length === 0}
              emptyIcon={<Users className="h-10 w-10" />}
              emptyText={t("contact.noGroups")}
            >
              <ul className="flex flex-col gap-1.5">
                {(groups ?? []).slice(0, limit).map((g) => (
                  <li key={g.threadId}>
                    <Link
                      href={`/chats/${g.contactId}/${g.threadId}?g=1`}
                      onClick={onClose}
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5"
                      style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
                    >
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                        style={{ background: "var(--chat-panel)" }}
                      >
                        <Users className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[0.875rem] font-medium" dir="auto">
                          {g.subject?.trim() || t("common.noSubject")}
                        </div>
                        <div className="text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                          👥 {g.participants.length + 1}
                          {g.lastMessageAt ? ` · ${formatListStamp(g.lastMessageAt)}` : ""}
                        </div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              <LoadMore list={groups} limit={limit} onMore={() => more("groups")} label={t("common.loadMore")} />
            </Section>
          )}

          {tab === "media" && (
            <Section
              loading={media === null}
              empty={!!media && media.length === 0}
              emptyIcon={<ImageIcon className="h-10 w-10" />}
              emptyText={t("threads.noMedia")}
            >
              <MediaGrid items={(media ?? []).slice(0, limit)} imageAlt={t("threads.image")} fileAlt={t("threads.file")} />
              <LoadMore list={media} limit={limit} onMore={() => more("media")} label={t("common.loadMore")} />
            </Section>
          )}

          {tab === "links" && (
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
      </div>

      {renaming && (
        <RenameSheet
          title={t("rename.contactTitle")}
          original={contact.name}
          current={alias}
          onSave={saveAlias}
          onClose={() => setRenaming(false)}
        />
      )}
    </div>
  );

}

export function MediaGrid({
  items,
  imageAlt,
  fileAlt,
}: {
  items: MediaItemDTO[];
  imageAlt: string;
  fileAlt: string;
}) {
  const images = items.filter((m) => m.isImage);
  const files = items.filter((m) => !m.isImage);
  return (
    <>
      {images.length > 0 && (
        <div className="mb-3 grid grid-cols-3 gap-1 sm:grid-cols-4">
          {images.map((m) => (
            <a
              key={`${m.messageId}-${m.index}`}
              href={`${m.url}?inline=1`}
              target="_blank"
              rel="noreferrer"
              className="aspect-square overflow-hidden rounded-md"
              style={{ background: "var(--chat-bg)" }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`${m.url}?inline=1`}
                alt={m.filename ?? imageAlt}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            </a>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {files.map((m) => (
            <li key={`${m.messageId}-${m.index}`}>
              <a
                href={m.url}
                download={m.filename ?? undefined}
                className="flex items-center gap-3 rounded-lg px-3 py-2"
                style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
              >
                <FileIcon className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.8125rem] font-medium" dir="auto">
                    {m.filename || fileAlt}
                  </div>
                  <div className="text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                    {formatSize(m.size)} · {formatListStamp(m.date)}
                  </div>
                </div>
                <Download className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Section({
  loading,
  empty,
  emptyIcon,
  emptyText,
  children,
}: {
  loading: boolean;
  empty: boolean;
  emptyIcon: React.ReactNode;
  emptyText: string;
  children: React.ReactNode;
}) {
  if (loading) {
    return (
      <div className="flex justify-center py-10" style={{ color: "var(--muted)" }}>
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }
  if (empty) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center"
        style={{ color: "var(--muted)" }}
      >
        {emptyIcon}
        <p className="text-sm">{emptyText}</p>
      </div>
    );
  }
  return <>{children}</>;
}

export function LoadMore<T>({
  list,
  limit,
  onMore,
  label,
}: {
  list: T[] | null;
  limit: number;
  onMore: () => void;
  label: string;
}) {
  if (!list || list.length <= limit) return null;
  return (
    <button
      onClick={onMore}
      className="mx-auto mt-3 block rounded-full px-4 py-1.5 text-[0.8125rem] font-medium"
      style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
    >
      {label}
    </button>
  );
}
