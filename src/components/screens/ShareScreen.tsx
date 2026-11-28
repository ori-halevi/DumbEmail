"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  File as FileIcon,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  X,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, ThreadDTO } from "@/lib/api/dto";
import { takePendingShare } from "@/lib/client/share-inbox";
import {
  DRAFT_SHARE_THREAD,
  clearPendingShare,
  getPendingShare,
  setPendingShare,
  setShareRecipient,
  setShareTarget,
  type PendingShare,
  type ShareRecipient,
} from "@/lib/client/pending-share";
import { Avatar } from "@/components/Avatar";
import { useT } from "@/components/prefs/PrefsProvider";
import { contactMatchesQuery, displayNameFor, formatBytes } from "@/lib/utils";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// ~18MB raw, not 20MB: base64 inflates ~33% on the wire and providers reject a
// whole message over ~25MB. Mirrors the send cap in ChatScreen (see the note there).
const MAX_ATTACH_BYTES = 18 * 1024 * 1024;

/** Which question this screen is asking. */
type Stage = "who" | "topic" | "name";

// Landing screen for "Share → DumbEmail".
//
// It asks two questions — who, and which conversation — and then steps out of the
// way: the person lands INSIDE that chat with the files already attached to the
// composer, free to add a line and send, or to press Back and choose differently.
//
// It deliberately has no composer and no send button of its own. It used to, and
// that was a second, poorer copy of a composer this app already has: no formatting,
// no recipient bar, no way to drop one of the files, no optimistic bubble — and a
// spinner to stand on while SMTP answered, on the one action where every chat app
// shows the message at once.
export function ShareScreen({ accountEmail }: { accountEmail: string }) {
  const t = useT();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ShareRecipient | null>(null);
  const [stage, setStage] = useState<Stage>("who");
  const [topics, setTopics] = useState<ThreadDTO[] | null>(null);
  const [name, setName] = useState("");

  // Read the share once, and keep it in the store for the whole flow — the staged
  // copies are deleted as they are read, so the store is the only lasting copy.
  useEffect(() => {
    let alive = true;
    (async () => {
      const held = getPendingShare();
      // The bridge is ALWAYS asked, even while a share is parked: a payload waiting
      // there is one the OS has just handed over, and it wins. Asking the store
      // first instead meant that leaving this screen with the hardware button —
      // which parks the share and clears nothing — made the NEXT share show the
      // PREVIOUS one's files, the new payload never read, because a second share is
      // a client-side push with no reload to re-run anything.
      const [taken, list] = await Promise.all([
        takePendingShare().catch(() => null),
        api.contacts().catch(() => ({ contacts: [] as ContactDTO[] })),
      ]);
      // The title counts too: an app that shares a page often sends a subject
      // and nothing else, and treating that as "nothing was shared" sent the
      // person back to the chat list from a share they had just made.
      const fresh =
        taken && (taken.files.length || taken.text || taken.url || taken.title) ? taken : null;

      // Into the store BEFORE the alive guard, deliberately: the staged copies are
      // deleted as they are read, so a Strict-Mode double run that dropped the
      // payload here had nothing left to read on its second pass and bounced the
      // person to the chat list — in dev only, and for nothing.
      let use: PendingShare | null = held;
      if (fresh) {
        const accepted: File[] = [];
        let running = 0;
        for (const f of fresh.files) {
          if (running + f.size > MAX_ATTACH_BYTES) break; // mirror the ~18MB send cap
          running += f.size;
          accepted.push(f);
        }
        use = {
          recipient: null,
          subject: fresh.title ?? "",
          body: [fresh.text, fresh.url].filter(Boolean).join("\n").trim(),
          files: accepted,
          target: null,
        };
        setPendingShare(use);
      }

      if (!alive) return;
      setContacts(list.contacts ?? []);
      if (!use) {
        router.replace("/chats");
        return;
      }
      // Coming BACK from a conversation the person decided against re-mounts this
      // screen, and the bridge has nothing left to give — so the parked share
      // answers with the same files and the same recipient, which is what makes
      // Back land on the topic list rather than on an empty screen. The stage
      // mirrors `pick`: a hand-typed address has no contact row and therefore no
      // topics to choose between, and sending it to the topic question left it
      // spinning on a list that could never arrive.
      setFiles(use.files);
      setPicked(use.recipient);
      setName(use.subject);
      setStage(use.recipient ? (use.recipient.contactId ? "topic" : "name") : "who");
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

  function pick(r: ShareRecipient) {
    setPicked(r);
    setShareRecipient(r);
    // A hand-typed address has no topics to choose between — it can only be a new
    // conversation, so that question is skipped rather than shown empty.
    setStage(r.contactId ? "topic" : "name");
  }

  /** Into the conversation, with the share aimed at it. */
  function enter(threadId: string, contactId: string, subject: string) {
    setShareTarget({ threadId, contactId, subject });
    // PUSH, not replace: entering a conversation is a step DOWN, and Back has to
    // come back up to the topic list — the person who taps the wrong topic needs
    // the ordinary way out, not an exit from the share. (The app's history is
    // hierarchical precisely because only downward steps push.)
    router.push(`/chats/${contactId}/${threadId}`);
  }

  function goNewTopic() {
    if (!picked) return;
    // A conversation that does not exist has no contact row either; the draft chat
    // builds its header from the recipient the share carries, and the send creates
    // both at once.
    enter(DRAFT_SHARE_THREAD, picked.contactId ?? DRAFT_SHARE_THREAD, name.trim());
  }

  /** Back steps through this screen's own questions before leaving the flow. */
  function stepBack() {
    if (stage === "name" && picked?.contactId) {
      setStage("topic");
      return;
    }
    if (stage === "name" || stage === "topic") {
      setPicked(null);
      setShareRecipient(null);
      setStage("who");
      return;
    }
    // Leaving the flow entirely: the share is abandoned, not parked.
    clearPendingShare();
    router.replace("/chats");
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

  const title =
    stage === "who"
      ? t("share.pickRecipient")
      : stage === "topic"
        ? t("share.pickTopic")
        : t("share.nameTopic");

  return (
    <div className="mx-auto flex min-h-[100dvh] max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      {/* Header */}
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={stepBack} aria-label={t("common.back")} className="shrink-0">
          <ArrowRight className="h-5 w-5 rtl:rotate-180" style={{ color: "var(--muted)" }} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{title}</div>
          <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {files.length === 0
              ? t("share.textOnly")
              : files.length === 1
                ? t("share.oneFile")
                : t("share.fileCount", { count: String(files.length) })}
          </div>
        </div>
      </div>

      {/* What is being shared — shown at every step, so it is never in doubt. */}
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

      {stage === "who" ? (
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
      ) : stage === "topic" ? (
        /* Which conversation — an existing topic, or a new one */
        <div className="mt-2 flex-1 overflow-y-auto">
          <button
            onClick={() => setStage("name")}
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
                onClick={() => enter(th.id, th.contactId, th.subject ?? "")}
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
        /* Name the new conversation. The subject is the one thing the chat cannot
           ask for afterwards: a mail without one arrives as "(no subject)". */
        <div className="flex flex-1 flex-col gap-3 px-3 pt-4">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") goNewTopic();
            }}
            placeholder={t("threads.subject")}
            dir="auto"
            autoFocus
            className="w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
          />
          <button
            onClick={goNewTopic}
            className="flex items-center justify-center gap-2 self-end rounded-full px-5 py-2.5 text-sm font-semibold text-white"
            style={{ background: "var(--accent)" }}
          >
            <Check className="h-4 w-4" />
            {t("share.continue")}
          </button>
        </div>
      )}
    </div>
  );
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
