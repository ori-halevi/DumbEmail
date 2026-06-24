"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageSquare, Loader2, Users, Info, Plus } from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, ThreadDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactProfileSheet } from "@/components/ContactProfileSheet";
import { ComposeSheet } from "@/components/ComposeSheet";
import { getThreads, saveThreads } from "@/lib/client/snapshot";
import { formatListStamp } from "@/lib/client/format";
import { useT } from "@/components/prefs/PrefsProvider";

export function ThreadsScreen({
  contactId,
  accountEmail,
}: {
  contactId: string;
  accountEmail: string;
}) {
  // `tr` (not `t`) — the threads map below already binds `t` to a thread.
  const tr = useT();
  const [contact, setContact] = useState<ContactDTO | null>(null);
  const [threads, setThreads] = useState<ThreadDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showNewTopic, setShowNewTopic] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    // Paint the persisted topic list instantly when we've been here before, then
    // reconcile from the server (which keeps the snapshot fresh).
    const snap = getThreads(accountEmail, contactId);
    if (snap) {
      setContact(snap.contact);
      setThreads(snap.threads);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    (async () => {
      try {
        const { contact, threads } = await api.threads(contactId);
        if (alive) {
          setContact(contact);
          setThreads(threads);
          saveThreads(accountEmail, contactId, contact, threads);
        }
      } catch (e) {
        // With a cached list already on screen, keep it rather than wiping it for
        // an error — only surface a failure when there was nothing to show. Offline
        // with nothing saved gets a calm "not saved offline" note, not a hard error.
        if (alive && !snap) {
          const offline = typeof navigator !== "undefined" && !navigator.onLine;
          setError(
            offline
              ? tr("offline.notSaved")
              : e instanceof Error
                ? e.message
                : tr("common.loadFailed"),
          );
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [contactId, reloadKey, accountEmail]);

  return (
    <div className="app-screen relative mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-panel)" }}>
      <Header
        back
        backHref="/chats"
        start={
          contact ? (
            <Avatar
              name={contact.customName || contact.name}
              color={contact.avatarColor}
              email={contact.email}
              size={38}
            />
          ) : undefined
        }
        title={contact ? contact.customName || contact.name : tr("common.loading")}
        // With an alias, surface the real name beneath it; otherwise the address.
        subtitle={contact ? (contact.customName ? contact.name : contact.email) : undefined}
        onTitleClick={contact ? () => setShowProfile(true) : undefined}
        actions={
          contact ? (
            <button
              onClick={() => setShowProfile(true)}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label={tr("contact.info")}
              title={tr("contact.info")}
            >
              <Info className="h-5 w-5" />
            </button>
          ) : undefined
        }
      />

      {showProfile && contact && (
        <ContactProfileSheet
          contact={contact}
          onClose={() => setShowProfile(false)}
          onRenamed={(customName) =>
            setContact((c) => {
              if (!c) return c;
              const next = { ...c, customName };
              // Keep the persisted topic-list snapshot in step with the rename.
              saveThreads(accountEmail, contactId, next, threads);
              return next;
            })
          }
        />
      )}
      {showNewTopic && contact && (
        <ComposeSheet
          to={{ address: contact.email, name: contact.name }}
          onClose={() => setShowNewTopic(false)}
        />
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
          <ul className="p-2 pb-24">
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

      {/* Prominent "open a new topic with this contact" affordance. */}
      {contact && !showProfile && !showNewTopic && (
        <button
          onClick={() => setShowNewTopic(true)}
          className="absolute z-20 flex items-center gap-2 rounded-full px-4 py-3 font-semibold text-white shadow-lg active:scale-95"
          style={{ background: "var(--accent)", bottom: "1.25rem", insetInlineEnd: "1.25rem" }}
          aria-label={tr("threads.newTopic")}
        >
          <Plus className="h-5 w-5" />
          {tr("threads.newTopic")}
        </button>
      )}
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
