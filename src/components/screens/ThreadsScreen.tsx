"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  MessageSquare,
  Loader2,
  Users,
  Image as ImageIcon,
  File as FileIcon,
  Download,
  X,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, MediaItemDTO, ThreadDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactTooltip } from "@/components/ContactTooltip";
import { useOnEscape } from "@/components/util/useOnEscape";
import { formatListStamp } from "@/lib/client/format";
import { useT } from "@/components/prefs/PrefsProvider";

export function ThreadsScreen({ contactId }: { contactId: string }) {
  // `tr` (not `t`) — the threads map below already binds `t` to a thread.
  const tr = useT();
  const [contact, setContact] = useState<ContactDTO | null>(null);
  const [threads, setThreads] = useState<ThreadDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showGallery, setShowGallery] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const { contact, threads } = await api.threads(contactId);
        if (alive) {
          setContact(contact);
          setThreads(threads);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : tr("common.loadFailed"));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [contactId, reloadKey]);

  return (
    <div className="app-screen mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-panel)" }}>
      <Header
        back
        backHref="/chats"
        start={
          contact ? (
            <Avatar name={contact.name} color={contact.avatarColor} email={contact.email} size={38} />
          ) : undefined
        }
        title={
          contact ? (
            <ContactTooltip email={contact.email} name={contact.name} senderType={contact.senderType}>
              {contact.name}
            </ContactTooltip>
          ) : (
            tr("common.loading")
          )
        }
        subtitle={contact?.email}
        actions={
          <button
            onClick={() => setShowGallery(true)}
            className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
            aria-label={tr("threads.sharedMedia")}
            title={tr("threads.sharedMedia")}
          >
            <ImageIcon className="h-5 w-5" />
          </button>
        }
      />

      {showGallery && (
        <MediaGallery contactId={contactId} onClose={() => setShowGallery(false)} />
      )}

      <div className="scroll-area flex-1 overflow-y-auto" style={{ background: "var(--chat-bg)" }}>
        {loading ? (
          <Center>
            <Loader2 className="h-8 w-8 animate-spin" />
          </Center>
        ) : error ? (
          <Center>
            <MessageSquare className="h-10 w-10" />
            <p className="text-sm">{error}</p>
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              className="rounded-lg px-4 py-2 text-sm font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
            >
              {tr("common.retry")}
            </button>
          </Center>
        ) : threads.length === 0 ? (
          <Center>
            <MessageSquare className="h-10 w-10" />
            <p className="text-sm">{tr("threads.empty")}</p>
          </Center>
        ) : (
          <ul className="p-2">
            {threads.map((t) => (
              <li key={t.id} className="mb-2">
                <Link
                  href={`/chats/${contactId}/${t.id}`}
                  className="flex items-center gap-3 rounded-xl px-3 py-3 active:scale-[0.99]"
                  style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
                >
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                    style={{ background: "var(--chat-bg)" }}
                  >
                    {t.isGroup ? (
                      <Users className="h-5 w-5" style={{ color: "var(--accent)" }} />
                    ) : (
                      <MessageSquare className="h-5 w-5" style={{ color: "var(--accent)" }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[15px] font-semibold" dir="auto">
                        {t.subject?.trim() || tr("common.noSubject")}
                      </span>
                      <span className="shrink-0 text-[11px]" style={{ color: "var(--muted)" }}>
                        {formatListStamp(t.lastMessageAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="auto">
                        {t.isGroup ? `👥 ${t.participants.length + 1} · ` : ""}
                        {t.snippet || tr("common.messages", { count: t.messageCount })}
                      </span>
                      {t.unreadCount > 0 && (
                        <span
                          className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white"
                          style={{ background: "var(--accent)" }}
                        >
                          {t.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Everything shared with this contact, gathered into one place — the "shared
// media" view every messenger has, here aggregated across all their threads.
function MediaGallery({ contactId, onClose }: { contactId: string; onClose: () => void }) {
  const t = useT();
  const [media, setMedia] = useState<MediaItemDTO[] | null>(null);
  useOnEscape(onClose);

  useEffect(() => {
    let alive = true;
    api
      .media(contactId)
      .then((r) => alive && setMedia(r.media))
      .catch(() => alive && setMedia([]));
    return () => {
      alive = false;
    };
  }, [contactId]);

  const images = (media ?? []).filter((m) => m.isImage);
  const files = (media ?? []).filter((m) => !m.isImage);

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("threads.sharedMedia")}</span>
      </div>

      <div className="scroll-area flex-1 overflow-y-auto p-3">
        {media === null ? (
          <Center>
            <Loader2 className="h-8 w-8 animate-spin" />
          </Center>
        ) : media.length === 0 ? (
          <Center>
            <ImageIcon className="h-10 w-10" />
            <p className="text-sm">
              {t("threads.noMedia")}
            </p>
          </Center>
        ) : (
          <>
            {images.length > 0 && (
              <div className="mb-4 grid grid-cols-3 gap-1 sm:grid-cols-4">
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
                      alt={m.filename ?? t("threads.image")}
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
                        <div className="truncate text-[13px] font-medium" dir="auto">
                          {m.filename || t("threads.file")}
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--muted)" }}>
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
        )}
      </div>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      style={{ color: "var(--muted)" }}
    >
      {children}
    </div>
  );
}
