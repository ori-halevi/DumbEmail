"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageSquare, Loader2, Users, Info, Plus, X } from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, ThreadDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactProfileSheet } from "@/components/ContactProfileSheet";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { getThreads, saveThreads } from "@/lib/client/snapshot";
import { formatListStamp } from "@/lib/client/format";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { signatureToAppend, styledBodyHtml } from "@/lib/prefs/prefs";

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
            <Avatar name={contact.name} color={contact.avatarColor} email={contact.email} size={38} />
          ) : undefined
        }
        title={contact ? contact.name : tr("common.loading")}
        subtitle={contact?.email}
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
        <ContactProfileSheet contact={contact} onClose={() => setShowProfile(false)} />
      )}
      {showNewTopic && contact && (
        <NewTopicSheet contact={contact} onClose={() => setShowNewTopic(false)} />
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

// Open a brand-new topic (a fresh subject) with this contact, the messenger way:
// a subject and a first line, then straight into the new chat.
function NewTopicSheet({ contact, onClose }: { contact: ContactDTO; onClose: () => void }) {
  const t = useT();
  const { prefs } = usePrefs();
  const router = useRouter();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    if (!body.trim() || sending) return;
    setSending(true);
    setError(null);
    const sig = signatureToAppend(prefs, true);
    const finalBody = sig ? `${body.trim()}\n\n${sig}` : body.trim();
    try {
      const res = await api.compose({
        to: [{ address: contact.email, name: contact.name }],
        subject: subject.trim(),
        body: finalBody,
        bodyHtml: styledBodyHtml(prefs, finalBody),
      });
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.loadFailed"));
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
      <div
        className="relative z-10 w-full max-w-md rounded-t-2xl p-4 sm:rounded-2xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-semibold" dir="auto">
            {t("threads.newTopicTitle", { name: contact.name })}
          </span>
          <button onClick={onClose} aria-label={t("common.close")}>
            <X className="h-5 w-5" style={{ color: "var(--muted)" }} />
          </button>
        </div>

        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t("threads.subject")}
          dir="auto"
          className="mb-2 w-full rounded-lg px-3 py-2 text-sm outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t("threads.firstMessage")}
          dir="auto"
          rows={4}
          autoFocus
          className="w-full resize-none rounded-lg px-3 py-2 text-sm outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />

        {error && (
          <p className="mt-2 text-[12px]" style={{ color: "#ef4444" }}>
            {error}
          </p>
        )}

        <div className="mt-3 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm font-medium"
            style={{ border: "1px solid var(--border)" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={start}
            disabled={!body.trim() || sending}
            className="flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t("threads.startTopic")}
          </button>
        </div>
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
