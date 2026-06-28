"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  MessageSquare,
  Loader2,
  Users,
  Info,
  Bookmark,
  Plus,
  MoreVertical,
  Trash2,
  Pencil,
  Bell,
  BellOff,
  Mail,
  MailOpen,
  Archive,
  ArchiveRestore,
  ListChecks,
  Check,
  X,
} from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, GroupThreadDTO, ThreadDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactProfileSheet } from "@/components/ContactProfileSheet";
import { ComposeSheet } from "@/components/ComposeSheet";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RenameSheet } from "@/components/RenameSheet";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { useLongPress } from "@/components/util/useLongPress";
import { useBackClose, useScreenBack } from "@/components/util/useBackClose";
import { useScrollRestore } from "@/components/util/useScrollRestore";
import { dropContact, dropThread, getThreads, saveThreads } from "@/lib/client/snapshot";
import { onUnreadChanged } from "@/lib/client/unread-events";
import { formatListStamp } from "@/lib/client/format";
import { useT } from "@/components/prefs/PrefsProvider";

export function ThreadsScreen({
  contactId,
  accountEmail,
  paneMode = false,
  selectedThreadId,
}: {
  contactId: string;
  accountEmail: string;
  // When rendered as the middle (topics) pane of the desktop shell: fill the pane
  // instead of centering, drop the Back chevron (the rail sits beside it), and
  // highlight the open topic. Mobile leaves these unset and is unchanged.
  paneMode?: boolean;
  selectedThreadId?: string;
}) {
  // `tr` (not `t`) — the threads map below already binds `t` to a thread.
  const tr = useT();
  const router = useRouter();
  const [contact, setContact] = useState<ContactDTO | null>(null);
  const [threads, setThreads] = useState<ThreadDTO[]>([]);
  // Group threads this contact also takes part in — shown beneath their private
  // topics so you can reach a shared conversation without opening the profile.
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showNewTopic, setShowNewTopic] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // The contact-level actions sheet (⋮) and the rename sheet it can open.
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);

  // Telegram-style multi-select over the topic list: long-press a topic to enter,
  // tap to add/remove, then act (delete) on the whole selection.
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Pending destructive confirmations + a shared busy flag while a purge runs.
  const [confirmDeleteTopics, setConfirmDeleteTopics] = useState(false);
  const [confirmDeleteContact, setConfirmDeleteContact] = useState(false);
  const [busy, setBusy] = useState(false);

  // Keep the topic-list scroll position across Back/forward.
  const scrollRef = useScrollRestore<HTMLDivElement>(
    `scroll:threads:${contactId}`,
    !loading && threads.length > 0,
  );

  const enterSelect = useCallback((id: string) => {
    setSelectionMode(true);
    setSelectedIds(new Set([id]));
  }, []);
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
  }, []);
  const exitSelect = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  // The device Back button leaves selection mode before it would exit the screen,
  // mirroring the ✕ in the selection bar.
  useBackClose(exitSelect, selectionMode);

  // Let the native browser Back pop back up to the inbox (this just clears any
  // stale Back-guard the screen we came from left armed — see useScreenBack).
  useScreenBack();

  // Delete every selected topic: optimistically drop the ones that purge cleanly,
  // keep the snapshot in step, and report a partial failure honestly. If nothing
  // is left the contact may be gone, so fall back to the chat list.
  async function deleteSelectedTopics() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBusy(true);
    const results = await Promise.allSettled(ids.map((id) => api.deleteThread(id)));
    const purged = new Set<string>();
    results.forEach((r, i) => {
      if (r.status === "fulfilled") purged.add(ids[i]);
    });
    for (const id of purged) dropThread(accountEmail, id);
    const left = threads.filter((t) => !purged.has(t.id));
    setThreads(left);
    if (contact) saveThreads(accountEmail, contactId, contact, left);
    setBusy(false);
    setConfirmDeleteTopics(false);
    exitSelect();
    if (purged.size < ids.length) setError(tr("delete.failed"));
    else if (left.length === 0) router.replace("/chats");
  }

  // Mark every selected topic read/unread together — mirrors \Seen per thread.
  // The direction follows the selection: if any picked topic is unread the action
  // reads them all; otherwise it marks them unread (one reminder dot each). A topic
  // with no incoming message can't go unread, so the reload reconciles the badge.
  async function markSelectedTopics(read: boolean) {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setThreads((prev) => {
      const next = prev.map((t) =>
        selectedIds.has(t.id) ? { ...t, unreadCount: read ? 0 : 1 } : t,
      );
      if (contact) saveThreads(accountEmail, contactId, contact, next);
      return next;
    });
    exitSelect();
    await Promise.allSettled(ids.map((id) => api.threadState(id, { seen: read })));
    setReloadKey((k) => k + 1);
  }

  // Delete the whole contact (every 1:1 topic with them): purge on the server,
  // drop the cached snapshots, and leave for the chat list.
  async function deleteContactNow() {
    if (!contact) return;
    setBusy(true);
    try {
      await api.deleteContact(contact.id);
      dropContact(accountEmail, contact.id);
      router.replace("/chats");
    } catch (e) {
      setBusy(false);
      setConfirmDeleteContact(false);
      setError(e instanceof Error ? e.message : tr("delete.failed"));
    }
  }

  // Mute / archive / rename the contact on the local 🟡 layer — optimistic, then
  // persisted (and the topic-list snapshot is kept in step). Nothing is signalled
  // to the other side.
  function patchContact(patch: { muted?: boolean; archived?: boolean; seen?: boolean; customName?: string | null }) {
    setMenuOpen(false);
    setContact((c) => {
      if (!c) return c;
      const next: ContactDTO = {
        ...c,
        muted: patch.muted ?? c.muted,
        archived: patch.archived ?? c.archived,
        // Archive is a real Inbox move — mirror inInbox so the row lands in/out of
        // the Archived area at once (a later sync reconciles).
        inInbox: patch.archived !== undefined ? !patch.archived : c.inInbox,
        // Read clears the badge; unread leaves one reminder dot (count = 1).
        unreadCount: patch.seen !== undefined ? (patch.seen ? 0 : 1) : c.unreadCount,
        customName: patch.customName !== undefined ? patch.customName : c.customName,
      };
      saveThreads(accountEmail, contactId, next, threads);
      return next;
    });
    api.contactState(contactId, patch).catch(() => setError(tr("chats.actionFailed")));
  }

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
    // Groups-in-common load alongside the private topics (best-effort: a failure
    // just leaves the shared-groups section out, the topic list still renders).
    api
      .contactProfile(contactId)
      .then((r) => alive && setGroups(r.groups))
      .catch(() => alive && setGroups([]));
    return () => {
      alive = false;
    };
  }, [contactId, reloadKey, accountEmail]);

  // Live-repaint the badge when the open chat marks a topic read: this pane stays
  // mounted beside the conversation on desktop, so without this the topic row (and
  // the contact's header count) keep showing "unread" until the next sync.
  useEffect(
    () =>
      onUnreadChanged((c) => {
        if (c.contactId !== contactId) return;
        setThreads((prev) =>
          prev.map((t) => (t.id === c.threadId ? { ...t, unreadCount: c.threadUnread } : t)),
        );
        setContact((prev) => (prev ? { ...prev, unreadCount: c.contactUnread } : prev));
      }),
    [contactId],
  );

  const contactName = contact ? contact.customName || contact.name : tr("common.loading");
  // Saved Messages — the chat with yourself (this contact is your own address).
  // Brand the header as Saved Messages rather than showing your own name/email.
  const isSelf =
    !!contact && contact.email.trim().toLowerCase() === accountEmail.trim().toLowerCase();
  const headerTitle = isSelf ? tr("savedMessages.title") : contactName;

  return (
    <div className={`app-screen relative flex flex-col ${paneMode ? "pane-fill" : "mx-auto max-w-2xl"}`} style={{ background: "var(--chat-panel)" }}>
      {selectionMode ? (
        <TopicSelectionBar
          count={selectedIds.size}
          anyUnread={threads.some((t) => selectedIds.has(t.id) && t.unreadCount > 0)}
          onCancel={exitSelect}
          onMark={(read) => selectedIds.size > 0 && void markSelectedTopics(read)}
          onDelete={() => selectedIds.size > 0 && setConfirmDeleteTopics(true)}
        />
      ) : (
        <Header
          back={!paneMode}
          backHref="/chats"
          start={
            isSelf ? (
              <div
                className="flex shrink-0 items-center justify-center rounded-full"
                style={{ width: 38, height: 38, background: "var(--accent)", color: "#fff" }}
              >
                <Bookmark className="h-5 w-5" />
              </div>
            ) : contact ? (
              <Avatar
                name={contact.customName || contact.name}
                color={contact.avatarColor}
                email={contact.email}
                size={38}
              />
            ) : undefined
          }
          title={headerTitle}
          // With an alias, surface the real name beneath it; otherwise the address.
          subtitle={
            isSelf
              ? tr("savedMessages.subtitle")
              : contact
                ? contact.customName
                  ? contact.name
                  : contact.email
                : undefined
          }
          onTitleClick={isSelf ? undefined : contact ? () => setShowProfile(true) : undefined}
          actions={
            contact ? (
              <>
                <button
                  onClick={() => setShowProfile(true)}
                  className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
                  aria-label={tr("contact.info")}
                  title={tr("contact.info")}
                >
                  <Info className="h-5 w-5" />
                </button>
                <button
                  onClick={() => setMenuOpen(true)}
                  className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
                  aria-label={tr("threads.contactActions")}
                  title={tr("threads.contactActions")}
                >
                  <MoreVertical className="h-5 w-5" />
                </button>
              </>
            ) : undefined
          }
        />
      )}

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

      {/* Contact-level actions (⋮): rename, multi-select, mute, archive, delete. */}
      {menuOpen && contact && (
        <BottomSheet onClose={() => setMenuOpen(false)} title={contactName}>
          <SheetRow
            icon={<Info className="h-5 w-5" />}
            label={tr("contact.info")}
            onClick={() => {
              setMenuOpen(false);
              setShowProfile(true);
            }}
          />
          <SheetRow
            icon={<Pencil className="h-5 w-5" />}
            label={tr("rename.contactAction")}
            onClick={() => {
              setMenuOpen(false);
              setRenaming(true);
            }}
          />
          {threads.length > 0 && (
            <SheetRow
              icon={<ListChecks className="h-5 w-5" />}
              label={tr("threads.selectTopics")}
              onClick={() => {
                setMenuOpen(false);
                setSelectionMode(true);
                setSelectedIds(new Set());
              }}
            />
          )}
          <SheetRow
            icon={contact.unreadCount > 0 ? <MailOpen className="h-5 w-5" /> : <Mail className="h-5 w-5" />}
            label={contact.unreadCount > 0 ? tr("chats.menu.markRead") : tr("chats.menu.markUnread")}
            onClick={() => patchContact({ seen: contact.unreadCount > 0 })}
          />
          <SheetRow
            icon={contact.muted ? <Bell className="h-5 w-5" /> : <BellOff className="h-5 w-5" />}
            label={contact.muted ? tr("chats.menu.unmute") : tr("chats.menu.mute")}
            onClick={() => patchContact({ muted: !contact.muted })}
          />
          <SheetRow
            icon={contact.inInbox ? <Archive className="h-5 w-5" /> : <ArchiveRestore className="h-5 w-5" />}
            label={contact.inInbox ? tr("chats.menu.archive") : tr("chats.menu.unarchive")}
            onClick={() => patchContact({ archived: contact.inInbox })}
          />
          <SheetRow
            icon={<Trash2 className="h-5 w-5" />}
            label={tr("chats.menu.deleteContact")}
            danger
            onClick={() => {
              setMenuOpen(false);
              setConfirmDeleteContact(true);
            }}
          />
        </BottomSheet>
      )}

      {renaming && contact && (
        <RenameSheet
          title={tr("rename.contactTitle")}
          original={contact.name}
          current={contact.customName}
          onSave={(name) => patchContact({ customName: name })}
          onClose={() => setRenaming(false)}
        />
      )}

      <div ref={scrollRef} className="scroll-area flex-1 overflow-y-auto" style={{ background: "var(--chat-bg)" }}>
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
        ) : threads.length === 0 && groups.length === 0 ? (
          <Center>
            {isSelf ? <Bookmark className="h-10 w-10" /> : <MessageSquare className="h-10 w-10" />}
            <p className="text-sm">{isSelf ? tr("savedMessages.empty") : tr("threads.empty")}</p>
          </Center>
        ) : (
          <div className="p-2 pb-24">
            {threads.length > 0 && (
              <ul>
                {threads.map((t) => (
                  <TopicRow
                    key={t.id}
                    thread={t}
                    contactId={contactId}
                    selectionMode={selectionMode}
                    selected={selectedIds.has(t.id)}
                    active={t.id === selectedThreadId}
                    onToggle={() => toggleSelect(t.id)}
                    onLongPress={() => (selectionMode ? toggleSelect(t.id) : enterSelect(t.id))}
                  />
                ))}
              </ul>
            )}
            {/* Shared groups follow the private topics — plain links (not part of
                the topic multi-select, which only acts on 1:1 conversations). */}
            {groups.length > 0 && (
              <>
                <div
                  className="px-3 pb-1.5 pt-3 text-[0.6875rem] font-semibold uppercase tracking-wide"
                  style={{ color: "var(--muted)" }}
                >
                  {tr("threads.sharedGroups")}
                </div>
                <ul>
                  {groups.map((g) => (
                    <GroupRow key={g.threadId} group={g} active={g.threadId === selectedThreadId} />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      {confirmDeleteTopics && (
        <ConfirmDialog
          title={
            selectedIds.size > 1
              ? tr("delete.topicsTitle", { count: selectedIds.size })
              : tr("delete.topicTitle")
          }
          body={selectedIds.size > 1 ? tr("delete.topicsBody") : tr("delete.topicBody")}
          confirmLabel={tr("delete.cta")}
          busy={busy}
          onConfirm={() => void deleteSelectedTopics()}
          onCancel={() => setConfirmDeleteTopics(false)}
        />
      )}

      {confirmDeleteContact && contact && (
        <ConfirmDialog
          title={tr("delete.contactTitle")}
          body={tr("delete.contactBody", { name: contact.customName || contact.name || contact.email })}
          confirmLabel={tr("delete.cta")}
          busy={busy}
          onConfirm={() => void deleteContactNow()}
          onCancel={() => setConfirmDeleteContact(false)}
        />
      )}

      {/* Prominent "open a new topic with this contact" affordance. */}
      {contact && !showProfile && !showNewTopic && !selectionMode && (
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

// The top bar shown while topics are being multi-selected — a ✕ to leave, the
// running count, and the bulk-delete action. Mirrors ChatScreen's message
// SelectionBar so the gesture feels identical across the app.
function TopicSelectionBar({
  count,
  anyUnread,
  onCancel,
  onMark,
  onDelete,
}: {
  count: number;
  // True if any selected topic is currently unread → the toggle reads them all.
  anyUnread: boolean;
  onCancel: () => void;
  onMark: (read: boolean) => void;
  onDelete: () => void;
}) {
  const tr = useT();
  return (
    <div
      className="flex items-center gap-1 px-2 py-2"
      style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
    >
      <button
        onClick={onCancel}
        aria-label={tr("chat.cancelSelection")}
        title={tr("chat.cancelSelection")}
        className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
      >
        <X className="h-5 w-5" />
      </button>
      <span className="flex-1 ps-1 text-sm font-semibold tabular-nums">
        {tr("chat.selectedCount", { count })}
      </span>
      <button
        onClick={() => onMark(anyUnread)}
        disabled={count === 0}
        aria-label={anyUnread ? tr("chats.menu.markRead") : tr("chats.menu.markUnread")}
        title={anyUnread ? tr("chats.menu.markRead") : tr("chats.menu.markUnread")}
        className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10 disabled:opacity-40"
      >
        {anyUnread ? <MailOpen className="h-5 w-5" /> : <Mail className="h-5 w-5" />}
      </button>
      <button
        onClick={onDelete}
        disabled={count === 0}
        aria-label={tr("chat.delete")}
        title={tr("chat.delete")}
        className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10 disabled:opacity-40"
      >
        <Trash2 className="h-5 w-5" style={{ color: "#dc2626" }} />
      </button>
    </div>
  );
}

// One topic row. Outside selection mode it's a Link (tap opens the conversation)
// whose long-press / right-click arms multi-select. Inside selection mode the
// whole row toggles its own selection instead of navigating.
function TopicRow({
  thread: t,
  contactId,
  selectionMode,
  selected,
  active = false,
  onToggle,
  onLongPress,
}: {
  thread: ThreadDTO;
  contactId: string;
  selectionMode: boolean;
  selected: boolean;
  // The topic currently open in the desktop chat pane — highlighted so the middle
  // pane shows what you're reading. Never set on mobile (one screen at a time).
  active?: boolean;
  onToggle: () => void;
  onLongPress: () => void;
}) {
  const tr = useT();
  // In selection mode a tap toggles this row — handled inside the long-press hook
  // (capture phase) so it can't be undone by the post-long-press synthetic click.
  const longPress = useLongPress(onLongPress, { onTap: selectionMode ? onToggle : undefined });

  const body = (
    <>
      {selectionMode && (
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
          style={{
            background: selected ? "var(--accent)" : "transparent",
            border: selected ? "none" : "2px solid var(--border)",
            color: "#fff",
          }}
          aria-hidden
        >
          {selected && <Check className="h-4 w-4" />}
        </span>
      )}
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
          <span className="truncate text-[0.9375rem] font-semibold" dir="auto">
            {t.subject?.trim() || tr("common.noSubject")}
          </span>
          <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
            {formatListStamp(t.lastMessageAt)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 flex-1 truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
            {t.isGroup ? `👥 ${t.participants.length + 1} · ` : ""}
            {t.snippet || tr("common.messages", { count: t.messageCount })}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {/* How many messages this topic holds — always shown. (When there's
                no snippet the count already fills the line on the left, so the
                chip would just duplicate it.) */}
            {t.snippet && t.messageCount > 0 && (
              <span
                className="flex items-center gap-0.5 text-[0.6875rem] tabular-nums"
                style={{ color: "var(--muted)" }}
                title={tr("common.messages", { count: t.messageCount })}
              >
                <MessageSquare className="h-3 w-3" />
                {t.messageCount}
              </span>
            )}
            {t.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold text-white"
                style={{ background: "var(--accent)" }}
              >
                {t.unreadCount}
              </span>
            )}
          </span>
        </div>
      </div>
    </>
  );

  // One element, always a Link, so the synthetic click that follows a long-press
  // is swallowed by useLongPress's onClickCapture (it would otherwise land on a
  // freshly-swapped button and immediately toggle the just-selected row). In
  // selection mode the hook's onTap toggles this row (capture phase) instead of
  // letting the Link navigate.
  return (
    <li className="mb-2">
      <Link
        href={`/chats/${contactId}/${t.id}`}
        {...longPress}
        aria-pressed={selectionMode ? selected : undefined}
        className="row-hover flex select-none items-center gap-3 rounded-xl px-3 py-3 active:scale-[0.99] [-webkit-touch-callout:none] [-webkit-user-select:none]"
        style={{
          background:
            (selectionMode && selected) || (!selectionMode && active)
              ? "var(--chat-header)"
              : "var(--chat-panel)",
          border: `1px solid ${(selectionMode && selected) || (!selectionMode && active) ? "var(--accent)" : "var(--border)"}`,
        }}
      >
        {body}
      </Link>
    </li>
  );
}

// One shared-group row — a quiet link into the group conversation (the `?g=1`
// marks it as a group so the chat opens with the right context). Mirrors
// TopicRow's look but carries no selection state.
function GroupRow({ group: g, active = false }: { group: GroupThreadDTO; active?: boolean }) {
  const tr = useT();
  return (
    <li className="mb-2">
      <Link
        href={`/chats/${g.contactId}/${g.threadId}?g=1`}
        className="row-hover flex select-none items-center gap-3 rounded-xl px-3 py-3 active:scale-[0.99]"
        style={{
          background: active ? "var(--chat-header)" : "var(--chat-panel)",
          border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
        }}
      >
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{ background: "var(--chat-bg)" }}
        >
          <Users className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[0.9375rem] font-semibold" dir="auto">
              {g.customName?.trim() || g.subject?.trim() || tr("common.noSubject")}
            </span>
            <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              {formatListStamp(g.lastMessageAt)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1 truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
              {`👥 ${g.participants.length + 1}`}
              {g.snippet ? ` · ${g.snippet}` : ""}
            </span>
            {g.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold text-white"
                style={{ background: "var(--accent)" }}
              >
                {g.unreadCount}
              </span>
            )}
          </div>
        </div>
      </Link>
    </li>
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
