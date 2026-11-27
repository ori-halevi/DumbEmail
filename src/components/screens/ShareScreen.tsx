"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  File as FileIcon,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Send,
  X,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, ThreadDTO } from "@/lib/api/dto";
import { takePendingShare } from "@/lib/client/share-inbox";
import { DRAFT_SHARE_THREAD, setPendingShare } from "@/lib/client/pending-share";
import { Avatar } from "@/components/Avatar";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { useHasFinePointer } from "@/components/util/useIsDesktop";
import { handleComposerSendKey } from "@/components/util/composerSendKeys";
import { contactMatchesQuery, displayNameFor, formatBytes } from "@/lib/utils";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// ~18MB raw, not 20MB: base64 inflates ~33% on the wire and providers reject a
// whole message over ~25MB. Mirrors the send cap in ChatScreen (see the note there).
const MAX_ATTACH_BYTES = 18 * 1024 * 1024;

type Recipient = {
  address: string;
  name: string | null;
  // The contact we already know, when the person picked one from the list. Null
  // for an address typed by hand — there are no existing topics to offer.
  contactId: string | null;
};

/** Where the share is going: an existing topic, or a conversation to be created. */
type Target = { threadId: string; subject: string };

// Landing screen for OS-level "Share → DumbEmail". The service worker stashed the
// shared files/text; here the user picks who to send them to (just like WhatsApp's
// share sheet), adds a line, and sends — which opens the freshly-created chat.
export function ShareScreen({ accountEmail }: { accountEmail: string }) {
  const t = useT();
  const { prefs } = usePrefs();
  const finePointer = useHasFinePointer();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Recipient | null>(null);
  // The chosen topic. Null while the topic list is on screen.
  const [target, setTarget] = useState<Target | null>(null);
  const [topics, setTopics] = useState<ThreadDTO[] | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // Consume the shared payload once, load the contact list, then settle. If there
  // is nothing to share (direct visit, double-consumed refresh) bounce to /chats.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [share, list] = await Promise.all([
        takePendingShare().catch(() => null),
        api.contacts().catch(() => ({ contacts: [] as ContactDTO[] })),
      ]);
      if (!alive) return;
      // The title counts too: an app that shares a page often sends a subject
      // and nothing else, and treating that as "nothing was shared" sent the
      // person back to the chat list from a share they had just made.
      if (!share || (!share.files.length && !share.text && !share.url && !share.title)) {
        router.replace("/chats");
        return;
      }
      const accepted: File[] = [];
      let running = 0;
      for (const f of share.files) {
        if (running + f.size > MAX_ATTACH_BYTES) break; // mirror the ~18MB send cap
        running += f.size;
        accepted.push(f);
      }
      setFiles(accepted);
      // Seed the message box with any shared text/url (e.g. a shared link),
      // and the subject line with the title the sharing app gave it.
      setBody([share.text, share.url].filter(Boolean).join("\n").trim());
      if (share.title) setSubject(share.title);
      setContacts(list.contacts ?? []);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [router]);

  // The topics this person already has. Shared into an existing one, the mail is
  // a real reply in a real conversation — which is what a chat app does, and what
  // sharing quietly failed to offer: every share opened yet another topic with
  // the same person.
  useEffect(() => {
    const cid = picked?.contactId;
    if (!cid) {
      setTopics(null);
      return;
    }
    let alive = true;
    setTopics(null);
    api
      .threads(cid)
      .then((r) => {
        if (alive) setTopics(r.threads ?? []);
      })
      .catch(() => {
        // No list is not a dead end: the new-topic row is always there.
        if (alive) setTopics([]);
      });
    return () => {
      alive = false;
    };
  }, [picked?.contactId]);

  const trimmed = query.trim();
  const filtered = useMemo(() => {
    if (!trimmed) return contacts;
    const needle = trimmed.toLowerCase();
    return contacts.filter((c) => contactMatchesQuery(c, needle));
  }, [contacts, trimmed]);
  // Offer an ad-hoc recipient when the search box itself is a valid address not
  // already in the list — so you can share to someone you've never mailed.
  const adHocEmail =
    EMAIL_RE.test(trimmed) &&
    !contacts.some((c) => c.email.toLowerCase() === trimmed.toLowerCase())
      ? trimmed
      : null;

  // Hand the share to the conversation instead of sending it here.
  //
  // This screen has no timeline to show a message in, so sending from it meant
  // standing on a spinner until SMTP answered — on the one action where every
  // chat app shows the message at once. The chat already sends optimistically,
  // with an undo window and a retry on the bubble, so the payload goes there and
  // the person goes with it.
  function doSend() {
    if (!picked || !target || sendingRef.current) return;
    if (!files.length && !body.trim()) {
      setError(t("share.nothingToSend"));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(null);
    setPendingShare({
      threadId: target.threadId,
      // A conversation that does not exist yet has no contact id either; the chat
      // builds its header from `to` until the send creates the real one.
      contactId: picked.contactId ?? DRAFT_SHARE_THREAD,
      to: { address: picked.address, name: picked.name },
      subject: target.subject,
      body: body.trim(),
      files,
    });
    router.replace(`/chats/${picked.contactId ?? DRAFT_SHARE_THREAD}/${target.threadId}`);
  }

  /** Back steps through this screen's own stages before leaving it. */
  function stepBack() {
    if (target) setTarget(null);
    else if (picked) setPicked(null);
    else router.replace("/chats");
  }

  // A hand-typed address has no topics to choose between, so that step is skipped
  // rather than shown empty.
  function pick(r: Recipient) {
    setPicked(r);
    if (!r.contactId) setTarget({ threadId: DRAFT_SHARE_THREAD, subject });
  }

  if (loading) {
    return (
      <div
        className="flex min-h-[100dvh] items-center justify-center"
        style={{ background: "var(--chat-bg)" }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--muted)" }} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[100dvh] max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      {/* Header */}
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button
          onClick={stepBack}
          aria-label={t("common.back")}
          className="shrink-0"
        >
          <ArrowRight className="h-5 w-5 rtl:rotate-180" style={{ color: "var(--muted)" }} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">
            {!picked
              ? t("share.pickRecipient")
              : !target
                ? t("share.pickTopic")
                : displayNameOf(picked)}
          </div>
          <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {files.length === 0
              ? t("share.textOnly")
              : files.length === 1
                ? t("share.oneFile")
                : t("share.fileCount", { count: String(files.length) })}
          </div>
        </div>
      </div>

      {/* Shared files preview */}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pt-3">
          {files.map((f, i) => (
            <div
              key={`${f.name}-${i}`}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.75rem]"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            >
              <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="max-w-[160px] truncate" dir="auto">
                {f.name}
              </span>
              <span style={{ color: "var(--muted)" }}>{formatBytes(f.size)}</span>
            </div>
          ))}
        </div>
      )}

      {!picked ? (
        <>
          {/* Recipient search */}
          <div className="px-3 pt-3">
            <div
              className="flex items-center gap-2 rounded-xl px-3 py-2"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            >
              <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("share.searchPlaceholder")}
                dir="auto"
                autoFocus
                className="w-full bg-transparent text-sm outline-none"
              />
              {query && (
                <button onClick={() => setQuery("")} aria-label={t("share.clearSearch")}>
                  <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
                </button>
              )}
            </div>
          </div>

          {/* Contact list */}
          <div className="mt-2 flex-1 overflow-y-auto">
            {adHocEmail && (
              <RecipientRow
                name={adHocEmail}
                email={adHocEmail}
                color="var(--accent)"
                sub={t("share.sendToAddress")}
                onClick={() => pick({ address: adHocEmail, name: null, contactId: null })}
              />
            )}
            {filtered
              .filter((c) => c.email.toLowerCase() !== accountEmail.toLowerCase())
              .map((c) => (
                <RecipientRow
                  key={c.id}
                  name={c.customName?.trim() || displayNameFor(c.name, c.email)}
                  email={c.email}
                  color={c.avatarColor}
                  sub={c.email}
                  onClick={() => pick({ address: c.email, name: c.name, contactId: c.id })}
                />
              ))}
            {!filtered.length && !adHocEmail && (
              <p className="px-4 py-8 text-center text-sm" style={{ color: "var(--muted)" }}>
                {t("share.noMatches")}
              </p>
            )}
          </div>
        </>
      ) : !target ? (
        /* Which conversation — an existing topic, or a new one */
        <div className="mt-2 flex-1 overflow-y-auto">
          <button
            onClick={() => setTarget({ threadId: DRAFT_SHARE_THREAD, subject })}
            className="flex w-full items-center gap-3 px-4 py-3 text-start active:bg-black/5"
          >
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
              style={{ background: "var(--accent)", color: "#fff" }}
            >
              <Plus className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{t("share.newTopic")}</span>
              <span className="block truncate text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {t("share.newTopicSub")}
              </span>
            </span>
          </button>

          {topics === null ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--muted)" }} />
            </div>
          ) : topics.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm" style={{ color: "var(--muted)" }}>
              {t("share.noTopics")}
            </p>
          ) : (
            topics.map((th) => (
              <button
                key={th.id}
                onClick={() =>
                  setTarget({ threadId: th.id, subject: th.subject ?? "" })
                }
                className="flex w-full items-center gap-3 px-4 py-2.5 text-start active:bg-black/5"
              >
                <span
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                  style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
                >
                  <MessageSquare className="h-4 w-4" style={{ color: "var(--muted)" }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium" dir="auto">
                    {th.customName?.trim() || th.subject || t("common.noSubject")}
                  </span>
                  {th.snippet && (
                    <span
                      className="block truncate text-[0.75rem]"
                      style={{ color: "var(--muted)" }}
                      dir="auto"
                    >
                      {th.snippet}
                    </span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      ) : (
        <>
          {/* Compose to the chosen recipient */}
          <div className="flex flex-1 flex-col gap-2 px-3 pt-3">
            {target.threadId === DRAFT_SHARE_THREAD ? (
              <input
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setTarget({ ...target, subject: e.target.value });
                }}
                placeholder={t("threads.subject")}
                dir="auto"
                className="w-full rounded-lg px-3 py-2 text-sm outline-none"
                style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
              />
            ) : (
              /* An existing conversation already has a subject, and changing it
                 would fork the thread — so it is shown, not offered. */
              <div
                className="truncate rounded-lg px-3 py-2 text-sm"
                style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "var(--muted)" }}
                dir="auto"
              >
                {target.subject || t("common.noSubject")}
              </div>
            )}
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              // The shared send-key policy — same contract as the chat and
              // new-conversation composers (Ctrl+Enter hatch, desktop-only
              // Enter-to-send, IME-safe), so a keyboard user can send here too.
              onKeyDown={(e) => {
                handleComposerSendKey(e, {
                  finePointer,
                  enterToSend: prefs.enterToSend,
                  send: () => void doSend(),
                });
              }}
              placeholder={t("share.captionPlaceholder")}
              dir="auto"
              rows={4}
              autoFocus
              className="w-full resize-none rounded-lg px-3 py-2 text-sm outline-none"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            />
            {error && (
              <p className="text-[0.75rem]" style={{ color: "#ef4444" }}>
                {error}
              </p>
            )}
          </div>

          {/* Send bar */}
          <div
            className="flex items-center justify-end gap-2 px-3 py-3"
            style={{ borderTop: "1px solid var(--border)" }}
          >
            <button
              onClick={doSend}
              disabled={sending}
              className="flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              style={{ background: "var(--accent)" }}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {t("share.send")}
            </button>
          </div>
        </>
      )}
    </div>
  );

  function displayNameOf(r: Recipient) {
    return r.name?.trim() || r.address;
  }
}

function RecipientRow({
  name,
  email,
  color,
  sub,
  onClick,
}: {
  name: string;
  email: string;
  color: string;
  sub: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-2.5 text-start active:bg-black/5"
    >
      <Avatar name={name} color={color} email={email} size={40} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" dir="auto">
          {name}
        </span>
        <span className="block truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
          {sub}
        </span>
      </span>
    </button>
  );
}

