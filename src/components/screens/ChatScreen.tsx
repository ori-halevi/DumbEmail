"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Loader2,
  Send,
  X,
  Paperclip,
  CornerUpLeft,
  RefreshCw,
  Users,
  File as FileIcon,
  Download,
  Info,
  Image as ImageIcon,
  Bold,
  Italic,
  List,
  Link2,
  Palette,
  Star,
  ShieldCheck,
  Copy,
  Check,
  EyeOff,
  UserPlus,
  Lock,
  Calendar,
  Clock,
  MapPin,
  RotateCcw,
  Package,
  Receipt,
  Search,
  ChevronUp,
  ChevronDown,
  SmilePlus,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type {
  AddressDTO,
  AttachmentDTO,
  CalendarEventDTO,
  ContactDTO,
  LinkPreviewDTO,
  MessageDTO,
  ThreadDTO,
  TrackingDTO,
} from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactTooltip } from "@/components/ContactTooltip";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { useCallbackRef } from "@/components/util/useCallbackRef";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useFloating } from "@/components/util/useFloating";
import { avatarColor, displayNameFor, normalizeSubject } from "@/lib/utils";
import { formatTime, formatDaySeparator, sameDay } from "@/lib/client/format";

// Composer palette: text colors and (lighter) highlight colors.
const TEXT_COLORS = ["#dc2626", "#ea580c", "#16a34a", "#2563eb", "#7c3aed", "#0d9488", "#111827"];
const HILITE_COLORS = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa"];

// Quick reactions are sent as an emoji-only REPLY — so a plain-mail recipient
// sees a real "👍" reply, and we render any emoji-only reply as a reaction.
const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
function reactionEmoji(body: string | null): string | null {
  if (!body) return null;
  const s = body.trim();
  if (!s || s.length > 16) return null;
  if (/[\p{L}\p{N}]/u.test(s)) return null; // has letters/digits → a real message
  return /\p{Extended_Pictographic}/u.test(s) ? s : null;
}

const UNDO_MS = 5000; // window to cancel a send before it actually goes out

type SendPayload = {
  body: string;
  bodyHtml: string | null;
  replyToMessageId: string | null;
  toOverride?: { address: string; name: string | null }[];
  includeHistory: boolean;
  fromAddress?: string;
  files?: File[];
};

export function ChatScreen({
  contactId,
  threadId,
  accountEmail,
}: {
  contactId: string;
  threadId: string;
  accountEmail: string;
}) {
  const { prefs } = usePrefs();
  const [thread, setThread] = useState<ThreadDTO | null>(null);
  const [contact, setContact] = useState<ContactDTO | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchingBodies, setFetchingBodies] = useState(false);
  const [bodiesError, setBodiesError] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  const [recipients, setRecipients] = useState<AddressDTO[]>([]);
  const [recipientsDirty, setRecipientsDirty] = useState(false);
  const [composerEmpty, setComposerEmpty] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [pendingUndo, setPendingUndo] = useState(false);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPayloadRef = useRef<SendPayload | null>(null);
  const pendingRestoreRef = useRef<{
    html: string;
    files: File[];
    replyTo: MessageDTO | null;
  } | null>(null);

  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);
  const [identities, setIdentities] = useState<string[]>([]);
  const [fromAddress, setFromAddress] = useState(accountEmail);
  const [error, setError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  function scrollToBottom(behavior: ScrollBehavior = "auto") {
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior, block: "end" }));
  }

  function isNearBottom(): boolean {
    const el = scrollRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  // Merge server rows with what's on screen, keyed by id — so a just-sent
  // (optimistic) bubble isn't dropped when a slower body-fetch/poll resolves.
  function mergeIn(incoming: MessageDTO[]) {
    setMessages((prev) => {
      const map = new Map<string, MessageDTO>();
      for (const m of prev) map.set(m.id, m);
      for (const m of incoming) map.set(m.id, m);
      return [...map.values()].sort((a, b) => a.date - b.date || a.id.localeCompare(b.id));
    });
  }

  // Load cached messages instantly, then open the thread (pull bodies + mark read).
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMessages([]);
    setBodiesError(false);
    (async () => {
      try {
        const cached = await api.messages(threadId, false);
        if (!alive) return;
        setThread(cached.thread);
        setContact(cached.contact);
        setMessages(cached.messages);
        setLoading(false);
        scrollToBottom();

        const needsBodies = cached.messages.some((m) => !m.hasBody);
        const needsRead = cached.messages.some((m) => !m.seen);
        if (needsBodies || needsRead) {
          if (needsBodies) setFetchingBodies(true);
          const stick = isNearBottom();
          const full = await api.messages(threadId, true);
          if (!alive) return;
          mergeIn(full.messages);
          setThread(full.thread);
          setContact(full.contact);
          setBodiesError(!!full.bodiesError);
          if (stick) scrollToBottom();
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "טעינה נכשלה");
      } finally {
        if (alive) {
          setLoading(false);
          setFetchingBodies(false);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [threadId]);

  // Retry the body/read fetch after an IMAP hiccup.
  async function retryBodies() {
    setBodiesError(false);
    setFetchingBodies(true);
    try {
      const full = await api.messages(threadId, true);
      mergeIn(full.messages);
      setBodiesError(!!full.bodiesError);
    } catch {
      setBodiesError(true);
    } finally {
      setFetchingBodies(false);
    }
  }

  // Sync + reload this thread. Shared by the background poll and the manual
  // refresh button; `manual` adds a spinner and a short result note.
  const pollingRef = useRef(false);
  const refresh = useCallbackRef(async (manual: boolean) => {
    if (pollingRef.current) return;
    if (!manual && document.visibilityState !== "visible") return;
    pollingRef.current = true;
    if (manual) {
      setRefreshing(true);
      setSyncNote(null);
    }
    try {
      const { newCount } = await api.sync();
      const stick = isNearBottom();
      const full = await api.messages(threadId, newCount > 0);
      mergeIn(full.messages);
      setThread(full.thread);
      setContact(full.contact);
      if (newCount > 0 && (stick || manual)) scrollToBottom("smooth");
      if (manual) setSyncNote(newCount > 0 ? `נוספו ${newCount} הודעות` : "אין הודעות חדשות");
    } catch {
      if (manual) setSyncNote("הרענון נכשל");
      /* background tick: transient — next tick retries */
    } finally {
      pollingRef.current = false;
      if (manual) setRefreshing(false);
    }
  });

  // Live updates: poll for new mail while the chat is open and visible.
  useEffect(() => {
    const handle = setInterval(() => void refresh(false), 25_000);
    return () => clearInterval(handle);
  }, [refresh]);

  // Auto-dismiss the manual-refresh note after a few seconds.
  useEffect(() => {
    if (!syncNote) return;
    const t = setTimeout(() => setSyncNote(null), 3000);
    return () => clearTimeout(t);
  }, [syncNote]);

  // Restore the per-thread draft (and clear the composer when switching threads).
  useEffect(() => {
    let alive = true;
    // Cancel a pending autosave from the previous thread — otherwise it fires
    // after the switch and writes the new thread's text into the old draft.
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    if (editorRef.current) editorRef.current.innerHTML = "";
    setComposerEmpty(true);
    api
      .getDraft(threadId)
      .then((r) => {
        if (alive && r.html && editorRef.current) {
          editorRef.current.innerHTML = r.html;
          setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [threadId]);

  // In-chat search: ids of messages matching the query (in order).
  const matches = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    if (!q) return [] as string[];
    return messages
      .filter((m) =>
        `${m.bodyText || m.snippet || ""} ${m.subject || ""}`.toLowerCase().includes(q),
      )
      .map((m) => m.id);
  }, [messages, chatQuery]);

  function scrollToMatch(id: string) {
    requestAnimationFrame(() =>
      scrollRef.current
        ?.querySelector(`[data-mid="${id}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" }),
    );
  }
  function gotoMatch(delta: number) {
    if (matches.length === 0) return;
    const next = (matchIdx + delta + matches.length) % matches.length;
    setMatchIdx(next);
    scrollToMatch(matches[next]);
  }

  // On a new query, jump to the most recent match.
  useEffect(() => {
    if (matches.length === 0) return;
    const idx = matches.length - 1;
    setMatchIdx(idx);
    scrollToMatch(matches[idx]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatQuery]);

  // Addresses we can send "as" (account + discovered aliases), for the From picker.
  useEffect(() => {
    let alive = true;
    api
      .identities()
      .then((r) => alive && setIdentities(r.addresses))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const byMessageId = useMemo(() => {
    const map = new Map<string, MessageDTO>();
    for (const m of messages) if (m.messageId) map.set(m.messageId, m);
    return map;
  }, [messages]);

  // Cluster emoji-only replies onto their parent message as reactions.
  const { reactionsByParent, reactionIds } = useMemo(() => {
    const byParent = new Map<string, Map<string, { count: number; mine: boolean }>>();
    const ids = new Set<string>();
    for (const m of messages) {
      const emoji = reactionEmoji(m.bodyText || m.snippet);
      if (!emoji || !m.inReplyTo) continue;
      const parent = byMessageId.get(m.inReplyTo);
      if (!parent) continue;
      ids.add(m.id);
      let agg = byParent.get(parent.id);
      if (!agg) {
        agg = new Map();
        byParent.set(parent.id, agg);
      }
      const cur = agg.get(emoji) ?? { count: 0, mine: false };
      cur.count++;
      if (m.direction === "out") cur.mine = true;
      agg.set(emoji, cur);
    }
    const out = new Map<string, { emoji: string; count: number; mine: boolean }[]>();
    for (const [pid, agg] of byParent) {
      out.set(
        pid,
        [...agg.entries()].map(([emoji, v]) => ({ emoji, count: v.count, mine: v.mine })),
      );
    }
    return { reactionsByParent: out, reactionIds: ids };
  }, [messages, byMessageId]);

  // The bubble timeline excludes reaction messages (shown on their parent instead).
  const visibleMessages = useMemo(
    () => messages.filter((m) => !reactionIds.has(m.id)),
    [messages, reactionIds],
  );

  // Send a reaction as an emoji-only reply, quoting the reacted message so a
  // plain-mail recipient sees WHAT you reacted to (like Apple's "Loved '…'").
  // The visible part stays just the emoji, so we still render it as a reaction.
  async function react(m: MessageDTO, emoji: string) {
    if (!m.messageId) return;
    try {
      const { message } = await api.send({
        threadId,
        contactId,
        body: emoji,
        bodyHtml: null,
        replyToMessageId: m.messageId,
        includeHistory: true,
      });
      mergeIn([message]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "התגובה נכשלה");
    }
  }

  // Display-name lookup for everyone who's appeared on the thread — used to label
  // the cast-change system lines.
  const castNames = useMemo(() => {
    const map = new Map<string, string>();
    const add = (addr: string | null | undefined, name: string | null | undefined) => {
      const a = (addr ?? "").trim().toLowerCase();
      if (!a) return;
      if (!map.has(a) || (name && name.trim())) map.set(a, displayNameFor(name ?? null, a));
    };
    for (const p of thread?.participants ?? []) add(p.address, p.name);
    for (const m of messages) {
      add(m.fromEmail, m.fromName);
      for (const x of m.to) add(x.address, x.name);
      for (const x of m.cc) add(x.address, x.name);
    }
    return map;
  }, [messages, thread]);

  // BCC heuristic: we received mail that doesn't list us in To/Cc → we're a
  // hidden recipient, and a reply-all would expose us. Channels/bots are skipped
  // (mailing lists legitimately don't address you by name).
  const youAreBcc = useMemo(() => {
    if (contact?.senderType === "channel" || contact?.senderType === "bot") return false;
    const self = accountEmail.toLowerCase();
    const incoming = messages.filter((m) => m.direction === "in");
    if (incoming.length === 0) return false;
    const last = incoming[incoming.length - 1];
    if (last.to.length === 0 && last.cc.length === 0) return false;
    return ![...last.to, ...last.cc].some((a) => (a.address ?? "").toLowerCase() === self);
  }, [messages, contact, accountEmail]);

  // The editable recipient list follows the thread's cast until the user edits
  // it: reset on thread switch, and re-sync whenever the cast loads/changes while
  // the user hasn't made manual edits (also resets it after a send).
  useEffect(() => {
    setRecipients(thread?.participants ?? []);
    setRecipientsDirty(false);
  }, [threadId]);
  useEffect(() => {
    if (!recipientsDirty) setRecipients(thread?.participants ?? []);
  }, [thread?.participants, recipientsDirty]);

  // Don't lose a held send when leaving/switching the chat — flush it silently.
  useEffect(() => {
    return () => flushPendingNow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  // Rich-text formatting via the (still universally supported) execCommand.
  // styleWithCSS=false makes bold/italic emit <b>/<i> tags rather than inline
  // styles, so they survive our attribute-stripping sanitizer.
  function format(command: string, value?: string) {
    try {
      document.execCommand("styleWithCSS", false, "false");
    } catch {
      /* not all engines expose this — ignore */
    }
    document.execCommand(command, false, value);
    editorRef.current?.focus();
    setComposerEmpty((editorRef.current?.innerText ?? "").trim().length === 0);
  }

  function addLink() {
    const url = window.prompt("כתובת קישור (URL):", "https://");
    if (url && url.trim()) format("createLink", url.trim());
  }

  // Apply a text (foreColor) or highlight (hiliteColor) color to the selection.
  // Uses styleWithCSS so it emits <span style="color/background-color"> — which
  // our sanitizer now preserves — then restores tag-mode for bold/italic.
  function colorize(command: "foreColor" | "hiliteColor", color: string) {
    try {
      document.execCommand("styleWithCSS", false, "true");
    } catch {
      /* ignore */
    }
    document.execCommand(command, false, color);
    try {
      document.execCommand("styleWithCSS", false, "false");
    } catch {
      /* ignore */
    }
    editorRef.current?.focus();
    setComposerEmpty((editorRef.current?.innerText ?? "").trim().length === 0);
  }

  // Actually send a held message. `silent` (on unmount) sends without touching
  // state — the message still lands and shows up on the next sync.
  function flushPendingNow(silent = false) {
    const payload = pendingPayloadRef.current;
    if (!payload) return;
    pendingPayloadRef.current = null;
    pendingRestoreRef.current = null;
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    const promise = api.send({ threadId, contactId, ...payload });
    if (silent) {
      void promise.catch(() => {});
      return;
    }
    setPendingUndo(false);
    setRecipientsDirty(false);
    promise
      .then(({ message }) => mergeIn([message]))
      .catch((e) => setError(e instanceof Error ? e.message : "השליחה נכשלה"));
  }

  // Cancel a held send and restore the composer to what it was.
  function undoPending() {
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    const restore = pendingRestoreRef.current;
    pendingPayloadRef.current = null;
    pendingRestoreRef.current = null;
    setPendingUndo(false);
    if (restore && editorRef.current) {
      editorRef.current.innerHTML = restore.html;
      setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
      setFiles(restore.files);
      setReplyTo(restore.replyTo);
    }
  }

  async function send() {
    const el = editorRef.current;
    if (!el) return;
    const text = (el.innerText ?? "").replace(/ /g, " ").trim();
    const html = el.innerHTML;
    if (!text && files.length === 0) return;
    if (recipientsDirty && recipients.length === 0) {
      setError("בחר לפחות נמען אחד");
      return;
    }

    setError(null);
    // Hold the send briefly so it can be undone (Gmail-style). If a previous
    // send is still in its undo window, flush it first so nothing is lost.
    flushPendingNow();
    pendingPayloadRef.current = {
      // The text part must be non-empty; fall back to the filenames.
      body: text || files.map((f) => f.name).join(", "),
      bodyHtml: text ? html : null,
      replyToMessageId: replyTo?.messageId ?? null,
      // Override the cast only when the user edited recipients; otherwise the
      // server computes the usual reply-all set.
      toOverride: recipientsDirty
        ? recipients.map((r) => ({ address: r.address ?? "", name: r.name ?? null }))
        : undefined,
      includeHistory,
      fromAddress: fromAddress !== accountEmail ? fromAddress : undefined,
      files: files.length ? files : undefined,
    };
    pendingRestoreRef.current = { html, files: [...files], replyTo };
    el.innerHTML = "";
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    api.deleteDraft(threadId).catch(() => {});
    setComposerEmpty(true);
    setFiles([]);
    setReplyTo(null);
    setPendingUndo(true);
    pendingTimerRef.current = setTimeout(() => flushPendingNow(), UNDO_MS);
  }

  function pickFiles(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    if (chosen.length) setFiles((prev) => [...prev, ...chosen]);
  }

  // Autosave the composer to a per-thread server draft (debounced).
  function scheduleDraftSave() {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      const el = editorRef.current;
      if (!el) return;
      if ((el.innerText ?? "").trim()) api.saveDraft(threadId, el.innerHTML).catch(() => {});
      else api.deleteDraft(threadId).catch(() => {});
    }, 800);
  }

  // Star/unstar a message — optimistic, reverting on failure.
  async function toggleFlag(m: MessageDTO) {
    const next = !m.flagged;
    mergeIn([{ ...m, flagged: next }]);
    try {
      const { message } = await api.setFlag(m.id, next);
      mergeIn([message]);
    } catch {
      mergeIn([{ ...m, flagged: m.flagged }]);
    }
  }

  // RSVP to a meeting invite — optimistic, reverting on failure.
  async function respondRsvp(m: MessageDTO, status: "accepted" | "declined" | "tentative") {
    const prev = m.rsvpStatus;
    mergeIn([{ ...m, rsvpStatus: status.toUpperCase() }]);
    try {
      const res = await api.rsvp(m.id, status);
      mergeIn([{ ...m, rsvpStatus: res.status }]);
    } catch (e) {
      mergeIn([{ ...m, rsvpStatus: prev }]);
      setError(e instanceof Error ? e.message : "שליחת התשובה נכשלה");
    }
  }

  const isGroup = thread?.isGroup ?? false;
  const participants = thread?.participants ?? [];

  // Recipient-editing state: who's new (looped in → attach history), who was
  // dropped (whisper to a subset), and whether the next send overrides the cast.
  const castAddrs = useMemo(
    () => new Set(participants.map((p) => (p.address ?? "").toLowerCase())),
    [participants],
  );
  const addedNew = recipients.some((r) => !castAddrs.has((r.address ?? "").toLowerCase()));
  const removedSome = participants.some(
    (p) =>
      !recipients.some(
        (r) => (r.address ?? "").toLowerCase() === (p.address ?? "").toLowerCase(),
      ),
  );
  const includeHistory = recipientsDirty && addedNew;
  const isWhisper = recipientsDirty && removedSome && !addedNew && recipients.length > 0;

  function removeRecipient(addr: string) {
    setRecipients((prev) => prev.filter((r) => (r.address ?? "") !== addr));
    setRecipientsDirty(true);
  }
  function addRecipient() {
    const entered = window.prompt("הוסף נמען לשיחה (כתובת אימייל):", "");
    const email = entered?.trim().toLowerCase();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
    setRecipients((prev) =>
      prev.some((r) => (r.address ?? "").toLowerCase() === email)
        ? prev
        : [...prev, { address: email, name: null }],
    );
    setRecipientsDirty(true);
  }
  function resetRecipients() {
    setRecipients(participants);
    setRecipientsDirty(false);
  }

  const headerTitle = isGroup
    ? thread?.subject?.trim() || "שיחה קבוצתית"
    : contact?.name ?? "טוען…";
  // For a 1:1, the title is a friendly name — let it reveal the full address.
  const headerTitleNode =
    !isGroup && contact ? (
      <ContactTooltip email={contact.email} name={contact.name} senderType={contact.senderType}>
        {headerTitle}
      </ContactTooltip>
    ) : (
      headerTitle
    );
  const headerSubtitle = refreshing
    ? "בודק הודעות חדשות…"
    : fetchingBodies
      ? "טוען תוכן…"
      : isGroup
        ? participantSummary(participants)
        : thread?.subject?.trim() || contact?.email;

  return (
    <div className="app-screen mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-bg)" }}>
      <Header
        back
        backHref={`/chats/${contactId}`}
        start={
          isGroup ? (
            <GroupAvatar />
          ) : contact ? (
            <Avatar name={contact.name} color={contact.avatarColor} email={contact.email} size={38} />
          ) : undefined
        }
        title={headerTitleNode}
        subtitle={headerSubtitle}
        actions={
          <>
            <button
              onClick={() => {
                setSearchOpen((v) => !v);
                setChatQuery("");
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label="חיפוש בשיחה"
              title="חיפוש בשיחה"
            >
              <Search className="h-5 w-5" />
            </button>
            <button
              onClick={() => void refresh(true)}
              disabled={refreshing}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10 disabled:opacity-60"
              aria-label="בדיקת הודעות חדשות"
              title="בדיקת הודעות חדשות"
            >
              <RefreshCw className={`h-5 w-5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowDetails(true)}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label="פרטי שיחה"
              title="פרטי שיחה"
            >
              <Info className="h-5 w-5" />
            </button>
          </>
        }
      />

      {searchOpen && (
        <div
          className="flex items-center gap-2 px-3 py-2"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          <input
            autoFocus
            value={chatQuery}
            onChange={(e) => setChatQuery(e.target.value)}
            placeholder="חיפוש בשיחה"
            className="h-8 flex-1 bg-transparent text-sm outline-none"
          />
          <span className="shrink-0 text-xs tabular-nums" style={{ color: "var(--muted)" }}>
            {matches.length ? `${matchIdx + 1}/${matches.length}` : chatQuery ? "0" : ""}
          </span>
          <button
            onClick={() => gotoMatch(-1)}
            disabled={!matches.length}
            aria-label="התאמה קודמת"
            className="disabled:opacity-40"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            onClick={() => gotoMatch(1)}
            disabled={!matches.length}
            aria-label="התאמה הבאה"
            className="disabled:opacity-40"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            onClick={() => {
              setSearchOpen(false);
              setChatQuery("");
            }}
            aria-label="סגירת חיפוש"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {showDetails && (
        <DetailsOverlay
          subject={thread?.subject ?? null}
          isGroup={isGroup}
          participants={participants}
          lastMessage={messages[messages.length - 1] ?? null}
          accountEmail={accountEmail}
          onClose={() => setShowDetails(false)}
        />
      )}

      {syncNote && (
        <div
          className="flex items-center justify-center py-1 text-center text-xs"
          style={{ background: "var(--chat-header)", color: "var(--muted)" }}
        >
          {syncNote}
        </div>
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        className="scroll-area flex-1 overflow-y-auto px-3 py-3"
        style={{ backgroundImage: "var(--wallpaper)" }}
      >
        {loading ? (
          <div className="flex h-full items-center justify-center" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
        ) : (
          <div className="mx-auto flex max-w-xl flex-col gap-1.5">
            {visibleMessages.map((m, i) => {
              const prev = visibleMessages[i - 1];
              const showDay = !prev || !sameDay(prev.date, m.date);
              const parent = m.inReplyTo ? byMessageId.get(m.inReplyTo) : undefined;
              // In a group, label an incoming bubble with its sender — but only
              // on the first of a run from that person (WhatsApp-style).
              const showSender =
                isGroup &&
                m.direction === "in" &&
                (showDay || !prev || prev.fromEmail !== m.fromEmail);
              // An email quirk with no chat equivalent: the subject can change
              // mid-thread. Mark it with a system line so the shift is visible.
              const subjectChanged =
                !!prev &&
                !!m.subject?.trim() &&
                normalizeSubject(prev.subject) !== normalizeSubject(m.subject);
              // Diff this message's cast (everyone but us) against the previous
              // one, so recipient additions/removals surface as system lines —
              // email's invisible recipient changes, made legible.
              const selfLc = accountEmail.toLowerCase();
              const cast = castOf(m, selfLc);
              const prevCast = prev ? castOf(prev, selfLc) : null;
              const joined = prevCast ? [...cast].filter((x) => !prevCast.has(x)) : [];
              const left = prevCast ? [...prevCast].filter((x) => !cast.has(x)) : [];
              const castLabel = (e: string) => firstName(castNames.get(e) ?? e);
              return (
                <div
                  key={m.id}
                  data-mid={m.id}
                  style={
                    chatQuery && matches[matchIdx] === m.id
                      ? { borderRadius: 10, outline: "2px solid var(--accent)" }
                      : undefined
                  }
                >
                  {showDay && <DaySeparator ms={m.date} />}
                  {subjectChanged && <SystemBubble text={`הנושא שונה: ${m.subject!.trim()}`} />}
                  {joined.map((e) => (
                    <SystemBubble key={`+${e}-${m.id}`} text={`➕ ${castLabel(e)} צורף/ה לשיחה`} />
                  ))}
                  {left.map((e) => (
                    <SystemBubble key={`-${e}-${m.id}`} text={`➖ ${castLabel(e)} הוסר/ה מהשיחה`} />
                  ))}
                  <Bubble
                    message={m}
                    parent={parent}
                    accountEmail={accountEmail}
                    showSender={showSender}
                    onReply={() => setReplyTo(m)}
                    onToggleFlag={() => toggleFlag(m)}
                    onRsvp={(status) => respondRsvp(m, status)}
                    reactions={reactionsByParent.get(m.id)}
                    onReact={(emoji) => react(m, emoji)}
                  />
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {bodiesError && (
        <div className="flex items-center justify-center gap-2 px-3 py-1.5 text-xs" style={{ color: "var(--muted)" }}>
          <span>לא ניתן לטעון את תוכן ההודעות.</span>
          <button onClick={retryBodies} className="font-semibold underline" style={{ color: "var(--accent)" }}>
            נסה שוב
          </button>
        </div>
      )}

      {error && (
        <div
          className="mx-3 mb-1 mt-1 flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs"
          style={{ background: "#fee2e2", color: "#b91c1c" }}
        >
          <span className="flex-1 text-center" dir="auto">
            {error}
          </span>
          <button onClick={() => setError(null)} aria-label="סגירה" className="shrink-0">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Reply preview */}
      {replyTo && (
        <div
          className="mx-3 mt-2 flex items-start gap-2 rounded-t-lg border-r-4 px-3 py-1.5"
          style={{ background: "var(--chat-header)", borderColor: "var(--accent)" }}
        >
          <CornerUpLeft className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold" style={{ color: "var(--accent)" }}>
              {replyTo.direction === "out" ? (
                "אתה"
              ) : (
                <ContactTooltip email={replyTo.fromEmail} name={replyTo.fromName}>
                  {replyTo.fromName || replyTo.fromEmail}
                </ContactTooltip>
              )}
            </div>
            <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="auto">
              {replyTo.snippet || replyTo.bodyText?.slice(0, 80) || replyTo.subject}
            </div>
          </div>
          <button onClick={() => setReplyTo(null)} aria-label="ביטול">
            <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
          </button>
        </div>
      )}

      {/* Recipient editor — whisper to a subset / loop someone in / drop someone.
          A compact "loop in" affordance for an unedited 1:1, the full bar else. */}
      {!isGroup && !recipientsDirty ? (
        <button
          onClick={addRecipient}
          className="mx-3 mt-2 flex items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-[11px] font-medium"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "var(--muted)" }}
        >
          <UserPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          צרף מישהו לשיחה
        </button>
      ) : (
        <RecipientBar
          recipients={recipients}
          dirty={recipientsDirty}
          isWhisper={isWhisper}
          includeHistory={includeHistory}
          onRemove={removeRecipient}
          onAdd={addRecipient}
          onReset={resetRecipients}
        />
      )}

      {/* Pending attachment previews */}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pt-2" style={{ background: "var(--chat-header)" }}>
          {files.map((f, i) => (
            <div
              key={`${f.name}-${i}`}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px]"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            >
              <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="max-w-[140px] truncate" dir="auto">{f.name}</span>
              <span style={{ color: "var(--muted)" }}>{formatSize(f.size)}</span>
              <button
                onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                aria-label="הסר קובץ"
              >
                <X className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* BCC safety — you received this without being on To/Cc */}
      {youAreBcc && (
        <div
          className="mx-3 mt-2 flex items-start gap-2 rounded-lg px-3 py-1.5 text-[11px]"
          style={{ background: "#fef3c7", color: "#92400e" }}
        >
          <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            קיבלת את ההודעה כעותק נסתר (BCC). מענה לכולם יחשוף שקראת אותה — עדיף להשיב לשולח בלבד.
          </span>
        </div>
      )}

      {/* Undo send — the message is held for a few seconds before going out */}
      {pendingUndo && (
        <div
          className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-[12px]"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          <span style={{ color: "var(--muted)" }}>ההודעה נשלחת…</span>
          <button
            onClick={undoPending}
            className="flex items-center gap-1 font-semibold"
            style={{ color: "var(--accent)" }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> בטל שליחה
          </button>
        </div>
      )}

      {/* Send-as identity picker — only when there's more than one address */}
      {identities.length > 1 && (
        <div
          className="mx-3 mt-2 flex items-center gap-2 text-[12px]"
          style={{ color: "var(--muted)" }}
        >
          <span>מאת:</span>
          <select
            value={fromAddress}
            onChange={(e) => setFromAddress(e.target.value)}
            dir="ltr"
            className="rounded bg-transparent text-[12px] font-medium outline-none"
            style={{ color: "var(--accent)" }}
          >
            {identities.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Composer */}
      <div className="flex items-end gap-2 px-2 py-2" style={{ background: "var(--chat-header)" }}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            pickFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <div
          className="flex flex-1 flex-col rounded-2xl px-3 py-1"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          {/* Formatting toolbar */}
          <div className="flex items-center gap-0.5 pb-0.5">
            <FormatButton label="מודגש" onClick={() => format("bold")}>
              <Bold className="h-4 w-4" />
            </FormatButton>
            <FormatButton label="נטוי" onClick={() => format("italic")}>
              <Italic className="h-4 w-4" />
            </FormatButton>
            <FormatButton label="רשימה" onClick={() => format("insertUnorderedList")}>
              <List className="h-4 w-4" />
            </FormatButton>
            <FormatButton label="קישור" onClick={addLink}>
              <Link2 className="h-4 w-4" />
            </FormatButton>
            <FormatButton label="צבע" onClick={() => setPaletteOpen((v) => !v)}>
              <Palette className="h-4 w-4" />
            </FormatButton>
          </div>
          {paletteOpen && (
            <div className="flex flex-wrap items-center gap-1 pb-1">
              <span className="text-[10px]" style={{ color: "var(--muted)" }}>
                טקסט
              </span>
              {TEXT_COLORS.map((c) => (
                <Swatch key={`t${c}`} color={c} onClick={() => colorize("foreColor", c)} />
              ))}
              <span className="ms-1 text-[10px]" style={{ color: "var(--muted)" }}>
                הדגשה
              </span>
              {HILITE_COLORS.map((c) => (
                <Swatch key={`h${c}`} color={c} onClick={() => colorize("hiliteColor", c)} />
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <div
              ref={editorRef}
              contentEditable
              role="textbox"
              aria-label="הודעה"
              dir="auto"
              data-placeholder="הודעה"
              onInput={(e) => {
                setComposerEmpty((e.currentTarget.innerText ?? "").trim().length === 0);
                scheduleDraftSave();
              }}
              onKeyDown={(e) => {
                // Enter sends (when the "Enter to send" preference is on);
                // Shift+Enter is always a newline. Skip while an IME is composing
                // (e.g. Enter confirming a candidate) so we don't fire off a
                // half-typed message.
                if (prefs.enterToSend && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              className="composer-input max-h-32 flex-1 overflow-y-auto py-1.5 text-sm outline-none"
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="mb-2 shrink-0"
              aria-label="צירוף קובץ"
            >
              <Paperclip className="h-5 w-5" style={{ color: "var(--muted)" }} />
            </button>
          </div>
        </div>
        <button
          onClick={send}
          disabled={composerEmpty && files.length === 0}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50"
          style={{ background: "var(--accent)" }}
          aria-label="שליחה"
        >
          <Send className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
}

// Toolbar button — mousedown-prevented so the editor keeps its selection.
function FormatButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded active:bg-black/10"
      style={{ color: "var(--muted)" }}
    >
      {children}
    </button>
  );
}

// A composer color swatch — mousedown-prevented so it keeps the editor selection.
function Swatch({ color, onClick }: { color: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={`צבע ${color}`}
      title={color}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="h-5 w-5 rounded-full"
      style={{ background: color, border: "1px solid var(--border)" }}
    />
  );
}

// Group conversations have no single counterparty, so use a neutral group glyph.
function GroupAvatar() {
  return (
    <div
      className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full text-white"
      style={{ background: "var(--accent)" }}
      aria-hidden
    >
      <Users className="h-5 w-5" />
    </div>
  );
}

// "4 משתתפים · דנה, יוסי, מיכל +1" — a compact roster for the chat header.
// The count includes you (you're in the group); `parts` lists only the others.
function participantSummary(parts: AddressDTO[]): string {
  if (parts.length === 0) return "";
  const names = parts.map((p) => firstName(displayNameFor(p.name, p.address ?? "")));
  const shown = names.slice(0, 3).join(", ");
  const extra = names.length > 3 ? ` +${names.length - 3}` : "";
  return `${parts.length + 1} משתתפים · ${shown}${extra}`;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

// The first shareable URL in a message (trailing punctuation trimmed).
function firstUrl(text: string | null): string | null {
  if (!text) return null;
  const m = /(https?:\/\/[^\s<>"')\]]+)/i.exec(text);
  return m ? m[1].replace(/[.,;:!?]+$/, "") : null;
}

// The editable recipient list for the next message: chips you can drop (whisper
// to a subset), a + to loop someone in (with history), and private/history hints.
function RecipientBar({
  recipients,
  dirty,
  isWhisper,
  includeHistory,
  onRemove,
  onAdd,
  onReset,
}: {
  recipients: AddressDTO[];
  dirty: boolean;
  isWhisper: boolean;
  includeHistory: boolean;
  onRemove: (addr: string) => void;
  onAdd: () => void;
  onReset: () => void;
}) {
  return (
    <div
      className="mx-3 mt-2 flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1.5"
      style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
    >
      <span className="text-[11px] font-medium" style={{ color: "var(--muted)" }}>
        אל:
      </span>
      {recipients.length === 0 && (
        <span className="text-[11px]" style={{ color: "#dc2626" }}>
          הוסף לפחות נמען אחד
        </span>
      )}
      {recipients.map((r, i) => (
        <span
          key={r.address ?? i}
          className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px]"
          style={{ background: "var(--chat-header)" }}
          dir="auto"
        >
          <ContactTooltip email={r.address} name={r.name}>
            {firstName(displayNameFor(r.name, r.address ?? ""))}
          </ContactTooltip>
          <button onClick={() => onRemove(r.address ?? "")} aria-label="הסר נמען">
            <X className="h-3 w-3" style={{ color: "var(--muted)" }} />
          </button>
        </span>
      ))}
      <button
        onClick={onAdd}
        className="flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[12px] font-medium"
        style={{ color: "var(--accent)" }}
      >
        <UserPlus className="h-3.5 w-3.5" /> צרף
      </button>
      {isWhisper && (
        <span
          className="flex items-center gap-0.5 text-[11px] font-medium"
          style={{ color: "var(--accent)" }}
          title="נשלח לחלק מהמשתתפים בלבד"
        >
          <Lock className="h-3 w-3" /> פרטי
        </span>
      )}
      {includeHistory && (
        <span
          className="text-[11px]"
          style={{ color: "var(--muted)" }}
          title="הנמענים החדשים יקבלו את היסטוריית השיחה"
        >
          ↻ ההיסטוריה תצורף
        </span>
      )}
      {dirty && (
        <button
          onClick={onReset}
          className="text-[11px] underline"
          style={{ color: "var(--muted)" }}
        >
          אפס
        </button>
      )}
    </div>
  );
}

// The "cast" of a message = everyone involved (sender + To + Cc) except us.
// Diffing consecutive casts is what makes recipient changes visible.
function castOf(m: MessageDTO, selfLc: string): Set<string> {
  const s = new Set<string>();
  const add = (a: string | null | undefined) => {
    const x = (a ?? "").trim().toLowerCase();
    if (x && x !== selfLc) s.add(x);
  };
  add(m.fromEmail);
  for (const t of m.to) add(t.address);
  for (const c of m.cc) add(c.address);
  return s;
}

function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// A shared link unfurled into a card (title / description / image), fetched
// lazily through our server-side preview endpoint.
function LinkPreview({ url }: { url: string }) {
  const [preview, setPreview] = useState<LinkPreviewDTO | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .linkPreview(url)
      .then((r) => alive && setPreview(r.preview))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url]);
  if (!preview || (!preview.title && !preview.image)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="mt-1 block overflow-hidden rounded-lg"
      style={{ border: "1px solid var(--border)", background: "var(--chat-panel)" }}
    >
      {preview.image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={preview.image}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="max-h-40 w-full object-cover"
        />
      )}
      <div className="px-2.5 py-1.5">
        {preview.siteName && (
          <div className="text-[10px] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
            {preview.siteName}
          </div>
        )}
        {preview.title && (
          <div className="line-clamp-2 text-[13px] font-semibold" dir="auto">
            {preview.title}
          </div>
        )}
        {preview.description && (
          <div
            className="mt-0.5 line-clamp-2 text-[12px]"
            style={{ color: "var(--muted)" }}
            dir="auto"
          >
            {preview.description}
          </div>
        )}
      </div>
    </a>
  );
}

// A voice note / audio attachment, played inline rather than downloaded.
function AudioPlayer({ att }: { att: AttachmentDTO }) {
  return (
    <audio
      controls
      preload="none"
      src={`${att.url}?inline=1`}
      className="w-full max-w-[240px]"
    />
  );
}

// A downloadable attachment, served from the cache by the parts endpoint.
function AttachmentChip({ att }: { att: AttachmentDTO }) {
  return (
    <a
      href={att.url}
      download={att.filename ?? undefined}
      className="flex items-center gap-2 rounded-lg px-2 py-1.5 active:opacity-80"
      style={{ background: "rgba(0,0,0,0.06)" }}
      dir="rtl"
    >
      <FileIcon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium" dir="auto">
          {att.filename || "קובץ מצורף"}
        </div>
        {att.size > 0 && (
          <div className="text-[10px]" style={{ color: "var(--muted)" }}>
            {formatSize(att.size)}
          </div>
        )}
      </div>
      <Download className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
    </a>
  );
}

// A package-tracking card lifted out of a shipping email — one tap to track.
function TrackingCard({ t }: { t: TrackingDTO }) {
  return (
    <a
      href={t.url}
      target="_blank"
      rel="noreferrer"
      className="my-1 flex items-center gap-2 rounded-lg px-2.5 py-2"
      style={{ border: "1px solid var(--border)", background: "var(--chat-panel)" }}
    >
      <Package className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold">עקוב אחר החבילה</div>
        <div className="truncate text-[11px]" style={{ color: "var(--muted)" }} dir="ltr">
          {t.carrier} · {t.number}
        </div>
      </div>
    </a>
  );
}

// A receipt's payment total, pulled out as a compact chip.
function ReceiptChip({ amount }: { amount: string }) {
  return (
    <div
      className="my-1 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[13px] font-semibold"
      style={{ border: "1px solid var(--border)", background: "var(--chat-panel)" }}
    >
      <Receipt className="h-4 w-4" style={{ color: "var(--accent)" }} />
      <span dir="ltr">{amount}</span>
    </div>
  );
}

// A detected one-time code, surfaced as a big tap-to-copy chip — the email
// equivalent of a bot handing you your login code.
function OtpChip({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable — ignore */
    }
  }
  return (
    <button
      onClick={copy}
      className="my-1 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-white"
      style={{ background: "var(--accent)" }}
    >
      <span className="text-base font-bold tabular-nums tracking-[0.2em]">{code}</span>
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      <span className="text-[11px] font-medium opacity-90">
        {copied ? "הועתק" : "העתק קוד"}
      </span>
    </button>
  );
}

// A meeting invite rendered as a card with one-tap RSVP — email's calendar
// machinery (iMIP) dressed as a familiar interactive message.
function fmtEventWhen(cal: CalendarEventDTO): string {
  if (cal.start == null) return "";
  const start = new Date(cal.start);
  const date = start.toLocaleDateString("he-IL", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  if (cal.allDay) return date;
  const t = (ms: number) =>
    new Date(ms).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  return cal.end != null ? `${date} · ${t(cal.start)}–${t(cal.end)}` : `${date} · ${t(cal.start)}`;
}

function RsvpButton({
  label,
  color,
  active,
  onClick,
}: {
  label: string;
  color: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex-1 rounded-md py-1 text-[12px] font-semibold"
      style={active ? { background: color, color: "#fff" } : { border: `1px solid ${color}`, color }}
    >
      {label}
    </button>
  );
}

function RsvpCard({
  cal,
  rsvpStatus,
  onRsvp,
}: {
  cal: CalendarEventDTO;
  rsvpStatus: string | null;
  onRsvp: (status: "accepted" | "declined" | "tentative") => void;
}) {
  const when = fmtEventWhen(cal);
  return (
    <div
      className="my-1 overflow-hidden rounded-lg"
      style={{ border: "1px solid var(--border)", background: "var(--chat-panel)" }}
    >
      <div
        className="flex items-center gap-2 px-2.5 py-1.5"
        style={{ background: "var(--chat-header)" }}
      >
        <Calendar className="h-4 w-4" style={{ color: "var(--accent)" }} />
        <span className="text-[12px] font-semibold">הזמנה לפגישה</span>
      </div>
      <div className="px-2.5 py-2">
        <div className="text-[14px] font-bold" dir="auto">
          {cal.summary || "(ללא נושא)"}
        </div>
        {when && (
          <div
            className="mt-1 flex items-center gap-1 text-[12px]"
            style={{ color: "var(--muted)" }}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            {when}
          </div>
        )}
        {cal.location && (
          <div
            className="mt-0.5 flex items-center gap-1 text-[12px]"
            style={{ color: "var(--muted)" }}
            dir="auto"
          >
            <MapPin className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{cal.location}</span>
          </div>
        )}
        {cal.canRespond && (
          <div className="mt-2 flex gap-1.5">
            <RsvpButton
              label="אישור"
              color="#16a34a"
              active={rsvpStatus === "ACCEPTED"}
              onClick={() => onRsvp("accepted")}
            />
            <RsvpButton
              label="אולי"
              color="#d97706"
              active={rsvpStatus === "TENTATIVE"}
              onClick={() => onRsvp("tentative")}
            />
            <RsvpButton
              label="דחייה"
              color="#dc2626"
              active={rsvpStatus === "DECLINED"}
              onClick={() => onRsvp("declined")}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// A centered, non-bubble line for email events with no chat equivalent.
function SystemBubble({ text }: { text: string }) {
  return (
    <div className="my-2 flex justify-center">
      <span
        className="max-w-[88%] truncate rounded-lg px-3 py-1 text-[11px] shadow-sm"
        style={{ background: "var(--chat-panel)", color: "var(--muted)" }}
        dir="auto"
        title={text}
      >
        {text}
      </span>
    </div>
  );
}

// Bottom-sheet with the conversation roster, subject, and the last message's
// To/Cc — the email metadata a plain chat header can't surface.
function DetailsOverlay({
  subject,
  isGroup,
  participants,
  lastMessage,
  accountEmail,
  onClose,
}: {
  subject: string | null;
  isGroup: boolean;
  participants: AddressDTO[];
  lastMessage: MessageDTO | null;
  accountEmail: string;
  onClose: () => void;
}) {
  useOnEscape(onClose);
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={onClose}
    >
      <div
        className="scroll-area mt-auto max-h-[85%] overflow-y-auto rounded-t-2xl"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
      >
        <div
          className="sticky top-0 flex items-center justify-between px-4 py-3"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <span className="font-semibold">{isGroup ? "פרטי הקבוצה" : "פרטי השיחה"}</span>
          <button onClick={onClose} aria-label="סגירה">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-4 py-3">
          <div className="text-xs" style={{ color: "var(--muted)" }}>
            נושא
          </div>
          <div className="mb-4 text-sm font-medium" dir="auto">
            {subject?.trim() || "(ללא נושא)"}
          </div>

          <div className="mb-1 text-xs" style={{ color: "var(--muted)" }}>
            {participants.length + 1} משתתפים
          </div>
          <ul>
            <PersonRow name="אתה" email={accountEmail} />
            {participants.map((p, i) => (
              <PersonRow
                key={p.address ?? i}
                name={displayNameFor(p.name, p.address ?? "")}
                email={p.address ?? ""}
              />
            ))}
          </ul>

          {lastMessage && <RecipientsSection message={lastMessage} />}
        </div>
      </div>
    </div>
  );
}

function PersonRow({ name, email }: { name: string; email: string }) {
  return (
    <li
      className="flex items-center gap-3 py-2"
      style={{ borderBottom: "1px solid var(--border)" }}
    >
      <Avatar name={name} color={avatarColor(email)} email={email} size={36} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium" dir="auto">
          {name}
        </div>
        {email && (
          <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="ltr">
            {email}
          </div>
        )}
      </div>
    </li>
  );
}

// To/Cc of the most recent message — the clearest snapshot of "who's on this".
// Each name reveals its full address on hover/tap.
function AddressList({ addrs }: { addrs: AddressDTO[] }) {
  return (
    <>
      {addrs.map((a, i) => (
        <span key={a.address ?? i}>
          {i > 0 && ", "}
          <ContactTooltip email={a.address} name={a.name}>
            {displayNameFor(a.name, a.address ?? "")}
          </ContactTooltip>
        </span>
      ))}
    </>
  );
}

function RecipientsSection({ message }: { message: MessageDTO }) {
  if (message.to.length === 0 && message.cc.length === 0) return null;
  return (
    <div className="mt-4 text-xs" style={{ color: "var(--muted)" }}>
      <div className="mb-1 font-semibold">נמעני ההודעה האחרונה</div>
      {message.to.length > 0 && (
        <div dir="auto">אל: <AddressList addrs={message.to} /></div>
      )}
      {message.cc.length > 0 && (
        <div dir="auto">עותק: <AddressList addrs={message.cc} /></div>
      )}
    </div>
  );
}

// Renders sanitized email HTML and, when remote images were held back for
// privacy, offers a one-tap reveal that swaps the stashed URLs into src.
function HtmlBody({
  html,
  className,
  style,
}: {
  html: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);
  const blocked = useMemo(() => html.includes("data-blocked-src"), [html]);

  const reveal = () => {
    ref.current?.querySelectorAll("img[data-blocked-src]").forEach((img) => {
      const src = img.getAttribute("data-blocked-src");
      if (src) {
        img.setAttribute("src", src);
        img.setAttribute("loading", "lazy");
        img.setAttribute("referrerpolicy", "no-referrer");
        img.removeAttribute("data-blocked-src");
      }
    });
    setRevealed(true);
  };

  return (
    <>
      {blocked && !revealed && (
        <button
          onClick={reveal}
          className="mb-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
          style={{ background: "rgba(0,0,0,0.06)", color: "var(--muted)" }}
        >
          <ImageIcon className="h-3 w-3" /> הצג תמונות חיצוניות
        </button>
      )}
      <div
        ref={ref}
        className={className ?? "email-html text-[14px] leading-relaxed"}
        style={style}
        dir="auto"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </>
  );
}

// The trimmed quoted/forwarded history, hidden behind a Gmail-style "•••".
function QuotedToggle({ content, isHtml }: { content: string; isHtml: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1">
      <button
        onClick={() => setOpen((o) => !o)}
        className="rounded px-1.5 text-[11px] font-semibold leading-none"
        style={{ background: "rgba(0,0,0,0.08)", color: "var(--muted)" }}
        aria-label={open ? "הסתר טקסט שצוטט" : "הצג טקסט שצוטט"}
      >
        {open ? "הסתר ציטוט" : "•••"}
      </button>
      {open &&
        (isHtml ? (
          <HtmlBody
            html={content}
            className="email-html mt-1 border-r-2 pr-2 text-[13px] opacity-70"
            style={{ borderColor: "var(--border)" }}
          />
        ) : (
          <div
            className="mt-1 whitespace-pre-wrap break-words border-r-2 pr-2 text-[13px] opacity-70"
            style={{ borderColor: "var(--border)" }}
            dir="auto"
          >
            {content}
          </div>
        ))}
    </div>
  );
}

function DaySeparator({ ms }: { ms: number }) {
  return (
    <div className="my-3 flex justify-center">
      <span
        className="rounded-full px-3 py-1 text-[11px] font-medium shadow-sm"
        style={{ background: "var(--chat-panel)", color: "var(--muted)" }}
      >
        {formatDaySeparator(ms)}
      </span>
    </div>
  );
}

function Bubble({
  message,
  parent,
  showSender,
  onReply,
  onToggleFlag,
  onRsvp,
  reactions,
  onReact,
}: {
  message: MessageDTO;
  parent?: MessageDTO;
  accountEmail: string;
  showSender?: boolean;
  onReply: () => void;
  onToggleFlag: () => void;
  onRsvp: (status: "accepted" | "declined" | "tentative") => void;
  reactions?: { emoji: string; count: number; mine: boolean }[];
  onReact: (emoji: string) => void;
}) {
  const out = message.direction === "out";
  const text = message.bodyText?.trim() || message.snippet || "";
  const empty = !message.hasBody && !message.snippet && !message.bodyHtml;
  const senderColor = avatarColor(message.fromEmail || message.fromName || "");
  // Unfurl a shared link — only for plain-text messages, to avoid previewing the
  // first tracking/unsubscribe link buried in an HTML newsletter.
  const linkUrl = message.bodyHtml ? null : firstUrl(text);

  const [reactOpen, setReactOpen] = useState(false);
  // Float the emoji picker via a portal + viewport clamp so it never hides off
  // the screen edges (it used to be an absolute child of the clipping scroll area).
  const { anchorRef, floatingRef, coords, mounted } = useFloating<HTMLButtonElement>(
    reactOpen,
    () => setReactOpen(false),
  );

  // Long-press to reply on touch devices (hover/double-click don't exist there).
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPress = () => {
    pressTimer.current = setTimeout(onReply, 450);
  };
  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  // In RTL, the sender's own messages sit on the left (justify-end), the other
  // party's on the right (justify-start) — matching WhatsApp/Telegram Hebrew.
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`} dir="rtl">
      <div
        onDoubleClick={onReply}
        onTouchStart={startPress}
        onTouchEnd={cancelPress}
        onTouchMove={cancelPress}
        className="group relative max-w-[85%] rounded-lg px-2.5 py-1.5 shadow-sm"
        style={{
          background: out ? "var(--bubble-out)" : "var(--bubble-in)",
          borderTopRightRadius: out ? undefined : 2,
          borderTopLeftRadius: out ? 2 : undefined,
        }}
      >
        {showSender && !out && (
          <div
            className="mb-0.5 text-[12px] font-semibold leading-tight"
            style={{ color: senderColor }}
            dir="auto"
          >
            <ContactTooltip email={message.fromEmail} name={message.fromName}>
              {message.fromName?.trim() || message.fromEmail}
            </ContactTooltip>
          </div>
        )}

        {parent && (
          <div
            className="mb-1 rounded border-r-2 px-2 py-1 text-[11px]"
            style={{ background: "rgba(0,0,0,0.05)", borderColor: "var(--accent)" }}
          >
            <div className="font-semibold" style={{ color: "var(--accent)" }}>
              {parent.direction === "out" ? (
                "אתה"
              ) : (
                <ContactTooltip email={parent.fromEmail} name={parent.fromName}>
                  {parent.fromName || parent.fromEmail}
                </ContactTooltip>
              )}
            </div>
            <div className="line-clamp-2 opacity-80" dir="auto">
              {parent.snippet || parent.bodyText?.slice(0, 100) || parent.subject}
            </div>
          </div>
        )}

        {message.otp && <OtpChip code={message.otp} />}

        {message.calendar && (
          <RsvpCard cal={message.calendar} rsvpStatus={message.rsvpStatus} onRsvp={onRsvp} />
        )}

        {message.tracking && <TrackingCard t={message.tracking} />}

        {message.amount && <ReceiptChip amount={message.amount} />}

        {empty ? (
          <span className="text-sm italic opacity-60">…</span>
        ) : message.bodyHtml ? (
          <HtmlBody html={message.bodyHtml} />
        ) : (
          <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed" dir="auto">
            {text}
          </div>
        )}

        {message.quoted && (
          <QuotedToggle content={message.quoted} isHtml={message.bodyHtml != null} />
        )}

        {linkUrl && <LinkPreview url={linkUrl} />}

        {message.attachments.length > 0 && (
          <div className="mt-1 flex flex-col gap-1">
            {message.attachments.map((a) =>
              a.contentType.toLowerCase().startsWith("audio/") ? (
                <AudioPlayer key={a.index} att={a} />
              ) : (
                <AttachmentChip key={a.index} att={a} />
              ),
            )}
          </div>
        )}

        {reactions && reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {reactions.map((r) => (
              <button
                key={r.emoji}
                onClick={() => {
                  // You can't un-react over email, so re-tapping your own would
                  // just send a duplicate — only add if it isn't already yours.
                  if (!r.mine) onReact(r.emoji);
                }}
                className="flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[12px] leading-none"
                style={{
                  background: r.mine ? "var(--accent)" : "rgba(0,0,0,0.06)",
                  color: r.mine ? "#fff" : "inherit",
                  cursor: r.mine ? "default" : "pointer",
                }}
                title={r.mine ? "כבר הגבת בתגובה זו" : "הוסף תגובה זו"}
              >
                <span>{r.emoji}</span>
                {r.count > 1 && <span className="text-[10px]">{r.count}</span>}
              </button>
            ))}
          </div>
        )}

        <div className="mt-0.5 flex items-center justify-end gap-1.5">
          <button
            ref={anchorRef}
            onClick={() => setReactOpen((v) => !v)}
            aria-label="הוסף תגובה"
            title="הוסף תגובה"
            className="flex items-center opacity-40 transition-opacity group-hover:opacity-100"
          >
            <SmilePlus className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
          </button>
          {reactOpen &&
            mounted &&
            createPortal(
              <div
                ref={floatingRef}
                className="fixed z-[100] flex gap-1 rounded-full px-2 py-1 shadow-md"
                style={{
                  top: coords?.top ?? 0,
                  left: coords?.left ?? 0,
                  visibility: coords ? "visible" : "hidden",
                  background: "var(--chat-panel)",
                  border: "1px solid var(--border)",
                }}
              >
                {REACTIONS.map((e) => (
                  <button
                    key={e}
                    onClick={() => {
                      onReact(e);
                      setReactOpen(false);
                    }}
                    className="text-[18px] leading-none transition-transform hover:scale-125"
                  >
                    {e}
                  </button>
                ))}
              </div>,
              document.body,
            )}
          <button
            onClick={onToggleFlag}
            aria-label={message.flagged ? "ביטול כוכב" : "סימון בכוכב"}
            title={message.flagged ? "ביטול כוכב" : "סימון בכוכב"}
            className={message.flagged ? "" : "opacity-40 transition-opacity group-hover:opacity-100"}
          >
            <Star
              className="h-3.5 w-3.5"
              style={{ color: message.flagged ? "#f5b301" : "var(--muted)" }}
              fill={message.flagged ? "#f5b301" : "none"}
            />
          </button>
          {/* Before the body is fetched we only know there's an attachment, not
              its details — show a hint paperclip until the chips arrive. */}
          {message.hasAttachments && message.attachments.length === 0 && (
            <Paperclip className="h-3 w-3" style={{ color: "var(--muted)" }} />
          )}
          {!out && message.verified && (
            <span className="flex items-center" title="הזהות אומתה (DKIM/DMARC)">
              <ShieldCheck
                className="h-3.5 w-3.5"
                style={{ color: "#16a34a" }}
                aria-label="הזהות אומתה"
              />
            </span>
          )}
          <span className="text-[10px]" style={{ color: "var(--muted)" }}>
            {formatTime(message.date)}
          </span>
        </div>

        <button
          onClick={onReply}
          className="absolute -bottom-2 left-1 rounded-full bg-black/10 p-1 opacity-50 transition-opacity group-hover:opacity-100"
          aria-label="השב"
        >
          <CornerUpLeft className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
