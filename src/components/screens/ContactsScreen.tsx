"use client";

import { useCallbackRef } from "@/components/util/useCallbackRef";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, Search, Loader2, Mail, History, AlertCircle, MessageSquare, MessageSquarePlus, Megaphone, Bot, MoreVertical, Pin, BellOff, Archive, ArchiveRestore, Clock, X, MailX, Bookmark, Users, Pencil, UserPlus, Send, ChevronRight } from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, GroupThreadDTO, SearchResultDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { LanguageButton } from "@/components/LanguageButton";
import { ProfileSheet } from "@/components/ProfileSheet";
import { RenameSheet } from "@/components/RenameSheet";
import { SyncBurst, type Burst } from "@/components/SyncBurst";
import { ContactTooltip } from "@/components/ContactTooltip";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose, useExitConfirm } from "@/components/util/useBackClose";
import { useKeyboardViewport } from "@/components/util/useKeyboardViewport";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { signatureToAppend, styledBodyHtml, dirFor } from "@/lib/prefs/prefs";
import type { TFunction } from "@/lib/i18n";
import { formatListStamp } from "@/lib/client/format";
import { getInbox, saveInbox } from "@/lib/client/snapshot";
import { warmInbox } from "@/lib/client/warm";
import { avatarColor, displayNameFor } from "@/lib/utils";

// The inbox split into messenger-style buckets. People/channels/bots are
// contacts; groups (2+ participants) get their own tab, listed by topic. Labels
// are i18n keys, resolved at render so the tabs follow the active language.
const TABS = [
  { key: "all", labelKey: "chats.tab.all" },
  { key: "person", labelKey: "chats.tab.person" },
  { key: "group", labelKey: "chats.tab.group" },
  { key: "channel", labelKey: "chats.tab.channel" },
  { key: "bot", labelKey: "chats.tab.bot" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export function ContactsScreen({
  accountEmail,
  displayName,
  isAdmin,
  lastSyncAt,
}: {
  accountEmail: string;
  displayName: string | null;
  isAdmin: boolean;
  lastSyncAt: number | null;
}) {
  const router = useRouter();
  const { prefs, locale, t } = usePrefs();
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<TabKey>("all");

  // Switching tab also records it, so returning to this screen (e.g. Back from a
  // group chat) restores the same bucket — React state alone is lost on remount.
  function selectTab(key: TabKey) {
    setTab(key);
    try {
      sessionStorage.setItem("chats:tab", key);
    } catch {
      /* storage unavailable (private mode) — tab just won't persist */
    }
  }
  const [menuContact, setMenuContact] = useState<ContactDTO | null>(null);
  // The contact whose custom name (alias) is being edited (null = sheet closed).
  const [renameContact, setRenameContact] = useState<ContactDTO | null>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  // New-conversation flow: a FAB → a tiny menu → the compose overlay. "direct"
  // opens a 1:1 (with a new or existing contact); "group" starts a group chat.
  const [compose, setCompose] = useState<null | "menu" | "direct" | "group">(null);
  // A typed-but-unknown email the user chose to start a chat with from search.
  const [directSeed, setDirectSeed] = useState<string | null>(null);
  const [msgResults, setMsgResults] = useState<SearchResultDTO[]>([]);
  const [searchingMsgs, setSearchingMsgs] = useState(false);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [remoteMore, setRemoteMore] = useState(false);
  const [booting, setBooting] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  // The sync flourish: a new object (fresh id) restarts the overlay even when the
  // count repeats. burstSeq just gives each firing a unique key.
  const [burst, setBurst] = useState<Burst | null>(null);
  const burstSeq = useRef(0);

  // The device Back button dismisses the compose FAB's little chat/group menu
  // (like tapping its backdrop) instead of leaving the inbox.
  useBackClose(() => setCompose(null), compose === "menu");

  // With an active search, Back just clears it (like the box's ✕) and returns to
  // the plain inbox — never an exit from the app while a search is on screen.
  useBackClose(() => setSearch(""), search.length > 0);

  // At the root inbox, leaving the app takes two Back presses: the first shows a
  // hint, a second (within a couple seconds) actually exits.
  const exitPrompting = useExitConfirm();

  // Swipe between tabs (Telegram-style): drag the list sideways to step through
  // the tab row. Direction-aware — in RTL the tabs read right-to-left, so a
  // rightward drag advances; in LTR a leftward drag does. Vertical scrolling is
  // left alone — we only engage once a gesture is clearly horizontal. Disabled
  // while searching (the list then spans every bucket, so tabs don't apply).
  const isRTL = dirFor(locale) === "rtl";
  const listRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ x: number; y: number; mode: "none" | "swipe" | "scroll" } | null>(null);
  const dragXRef = useRef(0);
  const [dragX, setDragX] = useState(0);
  const [sliding, setSliding] = useState(false);
  const setDrag = (v: number) => {
    dragXRef.current = v;
    setDragX(v);
  };

  // The tab one step from the current one in the drag's direction, or null at an
  // edge. A leftward drag (dx < 0) is "forward" in LTR and "backward" in RTL.
  function tabAfterDrag(dx: number): TabKey | null {
    const i = TABS.findIndex((tb) => tb.key === tab);
    const forward = isRTL ? dx > 0 : dx < 0;
    const next = i + (forward ? 1 : -1);
    return next >= 0 && next < TABS.length ? TABS[next].key : null;
  }

  function onSwipeStart(e: React.TouchEvent) {
    if (search || booting) return; // swipe-nav only on the plain, settled list
    const touch = e.touches[0];
    swipeRef.current = { x: touch.clientX, y: touch.clientY, mode: "none" };
  }
  function onSwipeMove(e: React.TouchEvent) {
    const s = swipeRef.current;
    if (!s) return;
    const touch = e.touches[0];
    const dx = touch.clientX - s.x;
    const dy = touch.clientY - s.y;
    // Lock the gesture once it's travelled enough: a clearly horizontal move is a
    // tab swipe, anything else stays a vertical scroll we keep our hands off.
    if (s.mode === "none" && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      s.mode = Math.abs(dx) > Math.abs(dy) * 1.3 ? "swipe" : "scroll";
      if (s.mode === "swipe") setSliding(false);
    }
    if (s.mode === "swipe") {
      const w = listRef.current?.clientWidth ?? 320;
      // Rubber-band at the ends (no tab that way) so the edge pushes back instead
      // of dragging into emptiness.
      const resist = tabAfterDrag(dx) ? 1 : 0.25;
      setDrag(Math.max(-w, Math.min(w, dx * resist)));
    }
  }
  function onSwipeEnd() {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s || s.mode !== "swipe") return;
    const w = listRef.current?.clientWidth ?? 320;
    const trigger = Math.max(56, w * 0.22);
    const dx = dragXRef.current;
    const next = Math.abs(dx) >= trigger ? tabAfterDrag(dx) : null;
    if (next) {
      // Slide the incoming tab in from the edge the drag was heading toward.
      const enterFrom = dx < 0 ? w : -w;
      selectTab(next);
      setSliding(false);
      setDrag(enterFrom);
      requestAnimationFrame(() => {
        setSliding(true);
        setDrag(0);
      });
    } else if (dx !== 0) {
      // Below the threshold — spring back to where we started.
      setSliding(true);
      setDrag(0);
    }
  }

  const reload = useCallbackRef(async () => {
    const [{ contacts }, { groups }] = await Promise.all([api.contacts(), api.groups()]);
    setContacts(contacts);
    setGroups(groups);
    saveInbox(accountEmail, contacts, groups);
  });

  // Kick off the sync flourish over the list. A real downpour of envelopes when
  // mail actually arrived (scaled to how much); a quiet light-sweep when a manual
  // refresh found nothing. Background polls with nothing new stay silent, and the
  // whole thing is opt-out via prefs — the status pill is the honest signal.
  function fireBurst(count: number, manual: boolean) {
    if (!prefs.syncBurst) return;
    if (count <= 0 && !manual) return;
    burstSeq.current += 1;
    setBurst({ id: burstSeq.current, kind: count > 0 ? "rain" : "shimmer", count });
  }

  const runSync = useCallbackRef(async (label: string, opts?: { manual?: boolean }) => {
    setSyncing(true);
    setStatusError(false);
    setStatus(label);
    try {
      const { newCount } = await api.sync();
      await reload();
      setStatus(newCount > 0 ? t("chats.added", { count: newCount }) : t("chats.allUpToDate"));
      fireBurst(newCount, opts?.manual ?? false);
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.syncFailed"));
    } finally {
      setSyncing(false);
    }
  });

  // Background polling: quietly pull new mail while the list is open and visible.
  const pollingRef = useCallbackRef(async () => {
    if (syncing || loadingOlder || document.visibilityState !== "visible") return;
    try {
      const { newCount } = await api.sync();
      await reload();
      if (newCount > 0) {
        setStatusError(false);
        setStatus(t("chats.added", { count: newCount }));
        fireBurst(newCount, false);
      }
    } catch {
      /* transient — next tick retries */
    }
  });

  // Auto-sync cadence follows the user's preference; turning it off stops the
  // background poll entirely (manual refresh still works).
  useEffect(() => {
    if (!prefs.autoSync) return;
    const handle = setInterval(() => void pollingRef(), prefs.syncIntervalSec * 1000);
    return () => clearInterval(handle);
  }, [pollingRef, prefs.autoSync, prefs.syncIntervalSec]);

  // Success/idle notes ("הכול מעודכן", "נוספו N הודעות") shouldn't linger forever
  // — clear them after a few seconds. Errors and in-flight notes stay put.
  useEffect(() => {
    if (!status || statusError || syncing || loadingOlder) return;
    const t = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(t);
  }, [status, statusError, syncing, loadingOlder]);

  // Restore the last-used tab on mount (set to "all" for SSR to match, then
  // adjust on the client to avoid a hydration mismatch).
  useEffect(() => {
    const saved = sessionStorage.getItem("chats:tab");
    if (saved && TABS.some((t) => t.key === saved)) setTab(saved as TabKey);
  }, []);

  // Boot: paint the persisted top-chats snapshot instantly (no boot spinner on a
  // return visit), then fetch the full list and sync. Reading localStorage in an
  // effect — not in initial state — keeps the SSR/CSR markup identical, so there's
  // no hydration mismatch; the snapshot just lands a frame later (still instant).
  useEffect(() => {
    let alive = true;
    const snap = getInbox(accountEmail);
    if (snap) {
      setContacts(snap.contacts);
      setGroups(snap.groups);
      setBooting(false);
    }
    (async () => {
      try {
        const [{ contacts }, { groups }] = await Promise.all([
          api.contacts(),
          api.groups(),
        ]);
        if (alive) {
          setContacts(contacts);
          setGroups(groups);
          saveInbox(accountEmail, contacts, groups);
          // Preload the first thread of each top chat in the background so they
          // open instantly and survive a connection drop.
          void warmInbox(accountEmail, contacts, groups);
        }
      } catch {
        /* ignore — the snapshot stays on screen; sync will populate when back online */
      } finally {
        if (alive) setBooting(false);
      }
      await runSync(lastSyncAt ? t("chats.syncingNew") : t("chats.syncingFirst"));
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced message search: as the query grows past 1 char, search the whole
  // mailbox (not just contact names) and show matching messages below.
  useEffect(() => {
    const q = search.trim();
    setRemoteNote(null);
    setRemoteMore(false);
    if (q.length < 2) {
      setMsgResults([]);
      setSearchingMsgs(false);
      return;
    }
    setSearchingMsgs(true);
    const handle = setTimeout(async () => {
      try {
        const { results } = await api.searchMessages(q);
        setMsgResults(results);
      } catch {
        setMsgResults([]);
      } finally {
        setSearchingMsgs(false);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [search]);

  // Search the whole mailbox on the server (IMAP), importing matches that were
  // never synced — then refresh contacts and the local results so the new hits
  // show up as real, openable messages. `all` pulls a big batch (with a warning).
  async function searchServer(all = false) {
    const q = search.trim();
    if (q.length < 2 || remoteSearching) return;
    setRemoteSearching(true);
    setRemoteNote(null);
    try {
      const { imported, more } = await api.searchRemote(q, all ? 500 : 40);
      setRemoteMore(more);
      await reload();
      try {
        const { results } = await api.searchMessages(q);
        setMsgResults(results);
      } catch {
        /* keep the prior results on a refresh hiccup */
      }
      setRemoteNote(
        imported > 0
          ? t("chats.searchServerDone", { count: imported })
          : t("chats.searchServerNone"),
      );
    } catch (e) {
      setRemoteNote(e instanceof Error ? e.message : t("common.loadFailed"));
    } finally {
      setRemoteSearching(false);
    }
  }

  async function loadOlder() {
    setLoadingOlder(true);
    setStatusError(false);
    setStatus(t("chats.loadOlder"));
    try {
      const { newCount, done } = await api.syncOlder();
      await reload();
      // Distinguish "reached the bottom" from "this UID window was empty
      // (deleted mail) but older messages still exist" — the latter advances on
      // the next click, so don't tell the user there's nothing left.
      setStatus(
        newCount > 0
          ? t("chats.olderAdded", { count: newCount })
          : done
            ? t("chats.olderNone")
            : t("chats.olderMore"),
      );
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("common.loadFailed"));
    } finally {
      setLoadingOlder(false);
    }
  }

  // Hide archived + still-snoozed from the tabs; a search reveals everything so
  // an archived/snoozed chat can always be found again (and un-archived).
  // Contact tabs show only contacts you talk to 1:1 (hasDirect); a contact who
  // exists only inside a group surfaces under the Groups tab, not here.
  const visibleBase = useMemo(() => {
    const now = Date.now();
    return contacts.filter(
      (c) =>
        c.hasDirect && !c.archived && !(c.snoozedUntil != null && c.snoozedUntil > now),
    );
  }, [contacts]);

  // Groups you haven't archived — the default Groups-tab population (a search
  // still reveals archived ones below, so they're always findable again).
  const liveGroups = useMemo(() => groups.filter((g) => !g.archived), [groups]);

  const counts = useMemo(() => {
    const c = { all: visibleBase.length, person: 0, group: liveGroups.length, channel: 0, bot: 0 };
    for (const x of visibleBase) {
      if (x.senderType === "channel") c.channel++;
      else if (x.senderType === "bot") c.bot++;
      else c.person++;
    }
    return c;
  }, [visibleBase, liveGroups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    // No search → hide archived; searching → span all groups so an archived one
    // can always be found (and re-opened to un-archive). Match name or alias.
    if (!q) return liveGroups;
    return groups.filter(
      (g) =>
        (g.subject ?? "").toLowerCase().includes(q) ||
        (g.customName ?? "").toLowerCase().includes(q),
    );
  }, [groups, liveGroups, search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = q ? contacts : visibleBase;
    // While searching, span every bucket — the message results below are already
    // mailbox-wide, so tab-scoping the contact matches would only hide hits.
    if (!q && tab !== "all") list = list.filter((c) => c.senderType === tab);
    if (q) {
      list = list.filter(
        (c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q),
      );
    }
    // Pinned first; a stable sort keeps recency order within each group.
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [contacts, visibleBase, search, tab]);

  // As soon as the search box looks like an email that isn't already a contact,
  // offer to open a chat with that address (assuming @gmail.com on a bare "@").
  const searchEmail = emailCandidate(search);
  const searchEmailKnown =
    searchEmail !== null && contacts.some((c) => c.email.toLowerCase() === searchEmail);

  async function applyState(
    contactId: string,
    patch: {
      pinned?: boolean;
      muted?: boolean;
      archived?: boolean;
      snoozedUntil?: number | null;
      customName?: string | null;
    },
  ) {
    setMenuContact(null);
    // Optimistic: reflect the change at once, then reconcile from the server.
    setContacts((prev) =>
      prev.map((c) =>
        c.id === contactId
          ? {
              ...c,
              pinned: patch.pinned ?? c.pinned,
              muted: patch.muted ?? c.muted,
              archived: patch.archived ?? c.archived,
              snoozedUntil:
                patch.snoozedUntil !== undefined ? patch.snoozedUntil : c.snoozedUntil,
              customName:
                patch.customName !== undefined ? patch.customName : c.customName,
            }
          : c,
      ),
    );
    try {
      await api.contactState(contactId, patch);
      await reload();
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.actionFailed"));
      await reload();
    }
  }

  async function unsubscribe(contactId: string) {
    setMenuContact(null);
    setStatusError(false);
    setStatus(t("chats.unsubSending"));
    try {
      const res = await api.unsubscribe(contactId);
      if (res.method === "http" && res.url) {
        window.open(res.url, "_blank", "noopener");
        setStatus(t("chats.unsubOpened"));
      } else {
        setStatus(t("chats.unsubSent"));
      }
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.unsubFailed"));
    }
  }

  return (
    <div className="app-screen relative mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-panel)" }}>
      <Header
        title={t("app.name")}
        actions={
          <>
            <LanguageButton />
            <button
              onClick={() => runSync(t("chats.syncing"), { manual: true })}
              disabled={syncing}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label={t("chats.sync")}
            >
              <RefreshCw className={`h-5 w-5 ${syncing ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowProfile(true)}
              className="ms-1 flex min-w-0 shrink items-center gap-2 rounded-full active:opacity-80"
              aria-label={t("profile.title")}
              title={t("profile.title")}
            >
              <span className="flex min-w-0 max-w-[42vw] flex-col leading-tight">
                <span className="truncate text-[13px] font-semibold">
                  {displayNameFor(displayName, accountEmail)}
                </span>
                <span
                  className="truncate text-[11px]"
                  style={{ color: "var(--muted)" }}
                  dir="ltr"
                >
                  {accountEmail}
                </span>
              </span>
              <Avatar
                name={displayNameFor(displayName, accountEmail)}
                color={avatarColor(accountEmail)}
                email={accountEmail}
                size={34}
              />
            </button>
          </>
        }
      />

      {/* Search */}
      <div className="px-3 py-2" style={{ background: "var(--chat-header)" }}>
        <div
          className="flex items-center gap-2 rounded-full px-3"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("chats.search")}
            className="h-9 w-full bg-transparent text-sm outline-none"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full active:bg-black/10"
              aria-label={t("chats.clearSearch")}
            >
              <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
            </button>
          )}
        </div>
      </div>

      {/* Tabs — the same mailbox, split into people / channels / bots */}
      <div
        className="flex gap-1 overflow-x-auto px-2 pb-1.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        {TABS.map((tabDef) => {
          const active = tab === tabDef.key;
          const count = counts[tabDef.key];
          return (
            <button
              key={tabDef.key}
              onClick={() => selectTab(tabDef.key)}
              aria-pressed={active}
              className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium"
              style={{
                background: active ? "var(--accent)" : "transparent",
                color: active ? "#fff" : "var(--muted)",
              }}
            >
              {t(tabDef.labelKey)}
              {count > 0 && (
                <span className="text-[11px]" style={{ opacity: 0.85 }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {status && (
        <div
          className="flex items-center justify-center gap-2 py-1.5 text-xs"
          style={{
            background: statusError ? "#fee2e2" : "var(--chat-header)",
            color: statusError ? "#b91c1c" : "var(--muted)",
          }}
        >
          {(syncing || loadingOlder) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {statusError && <AlertCircle className="h-3.5 w-3.5" />}
          {status}
        </div>
      )}

      {/* List — drag sideways to move between tabs. The sync flourish overlays
          this box as a non-scrolling sibling, so the heap stays put while rows
          scroll underneath it. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        className="scroll-area flex-1 overflow-y-auto"
        onTouchStart={onSwipeStart}
        onTouchMove={onSwipeMove}
        onTouchEnd={onSwipeEnd}
        onTouchCancel={onSwipeEnd}
      >
        <div
          className="flex min-h-full flex-col"
          style={{
            transform: dragX ? `translateX(${dragX}px)` : undefined,
            transition: sliding ? "transform 240ms cubic-bezier(0.22,0.61,0.36,1)" : undefined,
            willChange: dragX || sliding ? "transform" : undefined,
          }}
          onTransitionEnd={() => setSliding(false)}
        >
        {booting ? (
          <CenterMsg grow icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : (
          <>
            {/* Type an email that isn't a contact yet → start a chat with it */}
            {searchEmail && !searchEmailKnown && (
              <button
                onClick={() => {
                  setDirectSeed(searchEmail);
                  setCompose("direct");
                }}
                className="flex w-full items-center gap-3 px-3 py-3 text-start active:bg-black/5"
                style={{ borderBottom: "1px solid var(--border)" }}
              >
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
                  style={{ background: "var(--accent)" }}
                >
                  <MessageSquarePlus className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-medium">
                    {t("chats.startChatWith", { email: searchEmail })}
                  </div>
                  <div className="truncate text-[12px]" style={{ color: "var(--muted)" }} dir="ltr">
                    {searchEmail}
                  </div>
                </div>
              </button>
            )}

            {tab === "group"
              ? filteredGroups.length > 0 && (
                  <ul>
                    {filteredGroups.map((g) => (
                      <GroupThreadRow key={g.threadId} group={g} />
                    ))}
                  </ul>
                )
              : filtered.length > 0 && (
                  <>
                    {search.trim().length >= 1 && (
                      <SectionHeader>{t("chats.section.contacts")}</SectionHeader>
                    )}
                    <ul>
                      {filtered.map((c) => (
                        <ContactRow key={c.id} contact={c} onMenu={() => setMenuContact(c)} />
                      ))}
                    </ul>
                  </>
                )}

            {/* Message search results (mailbox-wide) */}
            {search.trim().length >= 2 && (
              <div>
                <SectionHeader>{t("chats.section.messages")}</SectionHeader>
                {searchingMsgs && msgResults.length === 0 ? (
                  <div className="flex justify-center py-4" style={{ color: "var(--muted)" }}>
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : msgResults.length === 0 ? (
                  <p className="px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                    {t("chats.noMessagesMatch")}
                  </p>
                ) : (
                  <ul>
                    {msgResults.map((r) => (
                      <MessageResultRow key={r.messageId} result={r} />
                    ))}
                  </ul>
                )}

                {/* Search the whole mailbox on the server (beyond the local cache) */}
                <div className="px-3 pb-3 pt-1">
                  <button
                    onClick={() => searchServer(false)}
                    disabled={remoteSearching}
                    className="flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-medium disabled:opacity-60"
                    style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
                  >
                    {remoteSearching ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                    {t("chats.searchServer")}
                  </button>
                  {remoteNote && (
                    <p className="mt-2 text-center text-[12px]" style={{ color: "var(--muted)" }}>
                      {remoteNote}
                    </p>
                  )}
                  {remoteMore && !remoteSearching && (
                    <button
                      onClick={() => {
                        if (window.confirm(t("chats.searchServerAllWarn"))) void searchServer(true);
                      }}
                      className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl py-2 text-[12px] font-medium"
                      style={{ border: "1px dashed var(--border)", color: "var(--muted)" }}
                    >
                      <AlertCircle className="h-3.5 w-3.5" />
                      {t("chats.searchServerAll")}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Load older — only on the unfiltered list */}
            {!search &&
              (tab === "group" ? filteredGroups.length > 0 : filtered.length > 0) && (
              <div className="p-3">
                <button
                  onClick={loadOlder}
                  disabled={loadingOlder}
                  className="flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-medium"
                  style={{ border: "1px solid var(--border)", color: "var(--muted)" }}
                >
                  {loadingOlder ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <History className="h-4 w-4" />
                  )}
                  {t("chats.loadOlder")}
                </button>
              </div>
            )}

            {/* Empty states */}
            {(tab === "group" ? filteredGroups.length === 0 : filtered.length === 0) &&
              !search && (
                <CenterMsg
                  grow
                  icon={tab === "group" ? <Users className="h-10 w-10" /> : <Mail className="h-10 w-10" />}
                  text={
                    syncing
                      ? t("chats.syncing")
                      : tab === "group"
                        ? t("chats.empty.groups")
                        : tab === "channel"
                          ? t("chats.empty.channels")
                          : tab === "bot"
                            ? t("chats.empty.bots")
                            : t("chats.empty.contacts")
                  }
                />
              )}
            {filtered.length === 0 && !!search && search.trim().length < 2 && (
              <p className="px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                {t("chats.noContactsMatch")}
              </p>
            )}
          </>
        )}
        </div>
      </div>
        <SyncBurst burst={burst} onDone={() => setBurst(null)} />
      </div>

      {menuContact && (
        <ActionSheet
          contact={menuContact}
          onClose={() => setMenuContact(null)}
          onApply={(patch) => applyState(menuContact.id, patch)}
          onUnsubscribe={() => unsubscribe(menuContact.id)}
          onRename={() => {
            setRenameContact(menuContact);
            setMenuContact(null);
          }}
        />
      )}

      {renameContact && (
        <RenameSheet
          title={t("rename.contactTitle")}
          original={renameContact.name}
          current={renameContact.customName}
          onSave={(name) => applyState(renameContact.id, { customName: name })}
          onClose={() => setRenameContact(null)}
        />
      )}

      {showSaved && <SavedOverlay onClose={() => setShowSaved(false)} />}

      {showProfile && (
        <ProfileSheet
          email={accountEmail}
          displayName={displayName}
          isAdmin={isAdmin}
          onClose={() => setShowProfile(false)}
          onOpenSaved={() => setShowSaved(true)}
        />
      )}

      {/* New conversation — compose FAB, its chat/group menu, and the overlay */}
      <button
        onClick={() => setCompose((c) => (c ? null : "menu"))}
        className="absolute bottom-5 z-30 flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg active:scale-95"
        style={{ background: "var(--accent)", insetInlineEnd: 20, boxShadow: "0 4px 14px rgba(0,0,0,0.35)" }}
        aria-label={t("chats.newConversation")}
        title={t("chats.newConversation")}
      >
        <Pencil className="h-6 w-6" />
      </button>

      {compose === "menu" && (
        <div className="absolute inset-0 z-30" onClick={() => setCompose(null)}>
          <div
            className="absolute bottom-24 flex flex-col items-end gap-2"
            style={{ insetInlineEnd: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <FabMenuItem icon={<UserPlus className="h-5 w-5" style={{ color: "var(--accent)" }} />} label={t("chats.newChat")} onClick={() => setCompose("direct")} />
            <FabMenuItem icon={<Users className="h-5 w-5" style={{ color: "var(--accent)" }} />} label={t("chats.newGroup")} onClick={() => setCompose("group")} />
          </div>
        </div>
      )}

      {/* "Press Back again to exit" — shown after the first exit-Back at the root */}
      {exitPrompting && (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-6 z-40 flex justify-center px-4"
          role="status"
          aria-live="polite"
        >
          <span
            className="rounded-full px-4 py-2 text-[13px] font-medium text-white shadow-lg"
            style={{ background: "rgba(0,0,0,0.82)" }}
          >
            {t("chats.pressBackToExit")}
          </span>
        </div>
      )}

      {(compose === "direct" || compose === "group") && (
        <ComposeOverlay
          mode={compose}
          contacts={contacts}
          accountEmail={accountEmail}
          initialEmail={compose === "direct" ? directSeed ?? undefined : undefined}
          onClose={() => {
            setCompose(null);
            setDirectSeed(null);
          }}
        />
      )}
    </div>
  );
}

function FabMenuItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium active:scale-95"
      style={{
        background: "var(--chat-panel)",
        border: "1px solid var(--border)",
        color: "var(--fg)",
        boxShadow: "0 4px 14px rgba(0,0,0,0.35)",
      }}
    >
      {icon}
      {label}
    </button>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="px-4 py-1.5 text-xs font-semibold"
      style={{ background: "var(--chat-header)", color: "var(--muted)" }}
    >
      {children}
    </div>
  );
}

function MessageResultRow({ result }: { result: SearchResultDTO }) {
  const t = useT();
  const isOut = result.direction === "out";
  const who = isOut ? t("common.you2") : result.fromName || result.fromEmail || "";
  return (
    <li>
      <Link
        href={`/chats/${result.contactId}/${result.threadId}`}
        className="flex items-center gap-3 px-3 py-2.5 active:bg-black/5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{ background: "var(--chat-bg)" }}
        >
          <MessageSquare className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[14px] font-semibold" dir="auto">
              {result.subject?.trim() || t("common.noSubject")}
            </span>
            <span className="shrink-0 text-[11px]" style={{ color: "var(--muted)" }}>
              {formatListStamp(result.date)}
            </span>
          </div>
          <div className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="auto">
            {isOut ? (
              <span className="font-medium">{who}: </span>
            ) : (
              <ContactTooltip
                email={result.fromEmail}
                name={result.fromName}
                className="font-medium"
              >
                {who}:{" "}
              </ContactTooltip>
            )}
            {result.snippet}
          </div>
        </div>
      </Link>
    </li>
  );
}

function ContactRow({ contact, onMenu }: { contact: ContactDTO; onMenu: () => void }) {
  const t = useT();
  // The user's alias wins the headline; the real name stays beside it (small,
  // muted, in parentheses) so the default identity is never lost.
  const shown = contact.customName || contact.name;
  return (
    <li className="flex items-stretch" style={{ borderBottom: "1px solid var(--border)" }}>
      <Link
        href={`/chats/${contact.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 active:bg-black/5"
      >
        <Avatar name={shown} color={contact.avatarColor} email={contact.email} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-baseline gap-1.5">
              {contact.senderType === "channel" && (
                <Megaphone className="h-3.5 w-3.5 shrink-0 self-center" style={{ color: "var(--muted)" }} />
              )}
              {contact.senderType === "bot" && (
                <Bot className="h-3.5 w-3.5 shrink-0 self-center" style={{ color: "var(--muted)" }} />
              )}
              <span className="min-w-0 truncate text-[15px] font-semibold">{shown}</span>
              {contact.customName ? (
                <span
                  className="min-w-0 shrink truncate text-[12px]"
                  style={{ color: "var(--muted)" }}
                  dir="auto"
                >
                  ({contact.name})
                </span>
              ) : (
                contact.email &&
                contact.email !== contact.name && (
                  <span
                    className="min-w-0 shrink truncate text-[12px]"
                    style={{ color: "var(--muted)" }}
                    dir="ltr"
                  >
                    {contact.email}
                  </span>
                )
              )}
            </span>
            <span
              className="flex shrink-0 items-center gap-1 text-[11px]"
              style={{ color: "var(--muted)" }}
            >
              {contact.pinned && <Pin className="h-3 w-3" style={{ fill: "currentColor" }} />}
              {formatListStamp(contact.lastMessageAt)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span
              className="flex min-w-0 items-center gap-1 text-[13px]"
              style={{ color: "var(--muted)" }}
              dir="auto"
            >
              {contact.muted && <BellOff className="h-3 w-3 shrink-0" />}
              <span className="truncate">{contact.lastSnippet}</span>
            </span>
            {contact.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white"
                style={{ background: contact.muted ? "var(--muted)" : "var(--accent)" }}
              >
                {contact.unreadCount}
              </span>
            )}
          </div>
        </div>
      </Link>
      <button
        onClick={onMenu}
        className="flex w-10 shrink-0 items-center justify-center active:bg-black/10"
        style={{ color: "var(--muted)" }}
        aria-label={t("chats.chatActions")}
      >
        <MoreVertical className="h-5 w-5" />
      </button>
    </li>
  );
}

// A group conversation row in the Groups tab — its subject is the group's name,
// with a roster of participants, opening straight into the chat.
function GroupThreadRow({ group }: { group: GroupThreadDTO }) {
  const t = useT();
  const names = group.participants
    .map((p) => displayNameFor(p.name, p.address ?? ""))
    .filter(Boolean);
  const roster =
    names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
  // The real subject is the group's default name; a user alias overrides the
  // headline but keeps the subject visible beside it (small, in parentheses).
  const subject = group.subject?.trim() || t("chats.groupChat");
  const shown = group.customName || subject;
  return (
    <li>
      <Link
        href={`/chats/${group.contactId}/${group.threadId}`}
        className="flex items-center gap-3 px-3 py-2.5 active:bg-black/5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <div
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
          style={{ background: "var(--accent)" }}
        >
          <Users className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="min-w-0 truncate text-[15px] font-semibold" dir="auto">
                {shown}
              </span>
              {group.customName && (
                <span
                  className="min-w-0 shrink truncate text-[12px]"
                  style={{ color: "var(--muted)" }}
                  dir="auto"
                >
                  ({subject})
                </span>
              )}
            </span>
            <div className="flex shrink-0 items-center gap-2" style={{ color: "var(--muted)" }}>
              {group.muted && <BellOff className="h-3 w-3 shrink-0" />}
              <span
                className="flex items-center gap-0.5 text-[11px] tabular-nums"
                title={t("chats.participants", { count: group.participants.length + 1 })}
              >
                <Users className="h-3 w-3" />
                {group.participants.length + 1}
              </span>
              <span className="text-[11px]">{formatListStamp(group.lastMessageAt)}</span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="auto">
              {group.snippet || roster || t("chats.participants", { count: group.participants.length + 1 })}
            </span>
            {group.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white"
                style={{ background: group.muted ? "var(--muted)" : "var(--accent)" }}
              >
                {group.unreadCount}
              </span>
            )}
          </div>
        </div>
      </Link>
    </li>
  );
}

// A few human-friendly snooze targets, computed in the browser's local time.
function snoozePresets(t: TFunction): { label: string; until: number }[] {
  const now = new Date();
  const at = (base: Date, hour: number) => {
    const d = new Date(base);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const nextWeek = new Date(now);
  nextWeek.setDate(now.getDate() + 7);
  return [
    { label: t("chats.snooze.3h"), until: now.getTime() + 3 * 3_600_000 },
    { label: t("chats.snooze.evening"), until: at(now, 20) },
    { label: t("chats.snooze.tomorrow"), until: at(tomorrow, 8) },
    { label: t("chats.snooze.nextWeek"), until: at(nextWeek, 8) },
  ].filter((p) => p.until > now.getTime());
}

function ActionSheet({
  contact,
  onClose,
  onApply,
  onUnsubscribe,
  onRename,
}: {
  contact: ContactDTO;
  onClose: () => void;
  onApply: (patch: {
    pinned?: boolean;
    muted?: boolean;
    archived?: boolean;
    snoozedUntil?: number | null;
  }) => void;
  onUnsubscribe: () => void;
  onRename: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  const [mode, setMode] = useState<"main" | "snooze">("main");
  // Back mirrors the sheet's own affordance: from the snooze sub-menu it steps
  // back to the main list (like its "back" row); from the main list it closes.
  useBackClose(() => (mode === "snooze" ? setMode("main") : onClose()));
  const snoozed = contact.snoozedUntil != null && contact.snoozedUntil > Date.now();
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <div
        className="relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-2"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <ContactTooltip
          email={contact.email}
          name={contact.name}
          senderType={contact.senderType}
          className="block truncate px-4 pb-1 pt-3 text-sm font-semibold"
        >
          {contact.customName || contact.name}
        </ContactTooltip>
        {mode === "main" ? (
          <ul>
            <SheetItem
              icon={<Pencil className="h-5 w-5" />}
              label={t("rename.contactAction")}
              onClick={onRename}
            />
            <SheetItem
              icon={<Pin className="h-5 w-5" />}
              label={contact.pinned ? t("chats.menu.unpin") : t("chats.menu.pin")}
              onClick={() => onApply({ pinned: !contact.pinned })}
            />
            <SheetItem
              icon={<BellOff className="h-5 w-5" />}
              label={contact.muted ? t("chats.menu.unmute") : t("chats.menu.mute")}
              onClick={() => onApply({ muted: !contact.muted })}
            />
            {snoozed ? (
              <SheetItem
                icon={<Clock className="h-5 w-5" />}
                label={t("chats.menu.unsnooze")}
                onClick={() => onApply({ snoozedUntil: null })}
              />
            ) : (
              <SheetItem
                icon={<Clock className="h-5 w-5" />}
                label={t("chats.menu.snooze")}
                onClick={() => setMode("snooze")}
              />
            )}
            <SheetItem
              icon={
                contact.archived ? (
                  <ArchiveRestore className="h-5 w-5" />
                ) : (
                  <Archive className="h-5 w-5" />
                )
              }
              label={contact.archived ? t("chats.menu.unarchive") : t("chats.menu.archive")}
              onClick={() => onApply({ archived: !contact.archived })}
            />
            {contact.canUnsubscribe && (
              <SheetItem
                icon={<MailX className="h-5 w-5" />}
                label={t("chats.menu.unsubscribe")}
                onClick={onUnsubscribe}
              />
            )}
          </ul>
        ) : (
          <ul>
            {snoozePresets(t).map((p) => (
              <SheetItem
                key={p.label}
                icon={<Clock className="h-5 w-5" />}
                label={p.label}
                onClick={() => onApply({ snoozedUntil: p.until })}
              />
            ))}
            <SheetItem
              icon={<X className="h-5 w-5" />}
              label={t("common.back")}
              onClick={() => setMode("main")}
            />
          </ul>
        )}
      </div>
    </div>
  );
}

function SheetItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        onClick={onClick}
        className="flex w-full items-center gap-3 px-4 py-3 text-[15px] active:bg-black/5"
      >
        <span style={{ color: "var(--muted)" }}>{icon}</span>
        {label}
      </button>
    </li>
  );
}

// Every starred message in one place — the "saved messages" collection.
function SavedOverlay({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [saved, setSaved] = useState<SearchResultDTO[] | null>(null);
  useOnEscape(onClose);
  useBackClose(onClose);
  useEffect(() => {
    let alive = true;
    api
      .saved()
      .then((r) => alive && setSaved(r.saved))
      .catch(() => alive && setSaved([]));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("profile.savedMessages")}</span>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto">
        {saved === null ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : saved.length === 0 ? (
          <CenterMsg
            icon={<Bookmark className="h-10 w-10" />}
            text={t("chats.savedEmpty")}
          />
        ) : (
          <ul>
            {saved.map((r) => (
              <MessageResultRow key={r.messageId} result={r} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CenterMsg({ icon, text, grow }: { icon: React.ReactNode; text: string; grow?: boolean }) {
  return (
    <div
      className={`flex ${grow ? "flex-1" : "h-full"} flex-col items-center justify-center gap-3 px-6 text-center`}
      style={{ color: "var(--muted)" }}
    >
      {icon}
      <p className="text-sm">{text}</p>
    </div>
  );
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Turn what's typed into a startable email once it looks like one. The instant an
// "@" appears we assume @gmail.com (the common case) and keep assuming it while
// the domain is still a prefix of "gmail.com"; type any other real domain and we
// honour it (only once it's a valid address). No "@" yet → it's a name search.
function emailCandidate(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s || /\s/.test(s) || !s.includes("@")) return null;
  const [local, domain] = s.split("@");
  if (!local) return null;
  if (domain === "" || "gmail.com".startsWith(domain)) return `${local}@gmail.com`;
  return EMAIL_RE.test(s) ? s : null;
}

// Start a new conversation. One recipient → a 1:1 chat (with a new address you
// type, or an existing contact you pick); two or more → a real group (one email
// to a shared To-set, so everyone sees each other). The subject is the topic /
// group name. On send it creates the contact+thread and jumps into the chat.
function ComposeOverlay({
  mode,
  contacts,
  accountEmail,
  initialEmail,
  onClose,
}: {
  mode: "direct" | "group";
  contacts: ContactDTO[];
  accountEmail: string;
  initialEmail?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { prefs, t } = usePrefs();
  const [recipients, setRecipients] = useState<{ address: string; name: string | null }[]>(
    initialEmail ? [{ address: initialEmail.toLowerCase(), name: null }] : [],
  );
  const [input, setInput] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [showSubject, setShowSubject] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useOnEscape(onClose);

  // The 1:1 "new chat" view is a full-screen fixed overlay with a composer at the
  // bottom. Pin it to the visual viewport so opening the keyboard doesn't pan the
  // whole thing (and its background) upward — only the composer rides the keyboard.
  const directOverlayRef = useRef<HTMLDivElement>(null);
  const directView = mode === "direct" && recipients.length === 1;
  useKeyboardViewport(directOverlayRef, directView);

  // Back mirrors the header affordance: from the 1:1 chat view it steps back to
  // the recipient picker (like the view's ‹ arrow); otherwise it closes compose.
  useBackClose(() => {
    if (directView) {
      setRecipients([]);
      setError(null);
      setShowSubject(false);
    } else {
      onClose();
    }
  });

  const selfLc = accountEmail.toLowerCase();

  // Existing contacts matching what's typed (by name or address), minus those
  // already added and yourself — so an existing user is one tap away.
  const suggestions = useMemo(() => {
    const q = input.trim().toLowerCase();
    if (!q) return [];
    return contacts
      .filter(
        (c) =>
          c.email.toLowerCase() !== selfLc &&
          !recipients.some((r) => r.address === c.email.toLowerCase()) &&
          (c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)),
      )
      .slice(0, 6);
  }, [input, contacts, recipients, selfLc]);

  // Messenger-style picker for a 1:1 chat — your whole address book (filtered by
  // what's typed), tap to open the chat. Plus a "start with this email" row when
  // a brand-new address is typed.
  const pickList = useMemo(() => {
    const q = input.trim().toLowerCase();
    return contacts
      .filter(
        (c) =>
          c.email.toLowerCase() !== selfLc &&
          (!q || c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)),
      )
      .slice(0, 60);
  }, [contacts, input, selfLc]);
  const typedEmail = EMAIL_RE.test(input.trim().toLowerCase()) ? input.trim().toLowerCase() : null;

  function addRecipient(address: string, name: string | null) {
    const a = address.trim().toLowerCase();
    if (!a) return;
    if (a === selfLc) {
      setError(t("chats.errSelfRecipient"));
      return;
    }
    setError(null);
    setInput("");
    setRecipients((prev) => (prev.some((r) => r.address === a) ? prev : [...prev, { address: a, name }]));
  }
  function removeRecipient(addr: string) {
    setRecipients((prev) => prev.filter((r) => r.address !== addr));
  }
  // Turn the typed text into a recipient: a valid email goes in as-is, otherwise
  // the top contact suggestion (so typing a name + Enter picks that person).
  function commitTyped() {
    const a = input.trim().toLowerCase();
    if (!a) return;
    if (EMAIL_RE.test(a)) addRecipient(a, null);
    else if (suggestions.length) addRecipient(suggestions[0].email, suggestions[0].name);
    else setError(t("chats.errInvalidEmail"));
  }

  async function submit() {
    // Fold any half-typed recipient into the list before sending.
    let recips = recipients;
    const typed = input.trim().toLowerCase();
    if (typed) {
      if (EMAIL_RE.test(typed)) {
        if (typed === selfLc) {
          setError(t("chats.errSelfRecipient"));
          return;
        }
        if (!recips.some((r) => r.address === typed)) recips = [...recips, { address: typed, name: null }];
      } else if (suggestions.length) {
        const s = suggestions[0];
        const a = s.email.toLowerCase();
        if (!recips.some((r) => r.address === a)) recips = [...recips, { address: a, name: s.name }];
      } else {
        setError(t("chats.errInvalidEmail"));
        return;
      }
    }
    if (recips.length === 0) {
      setError(t("chats.errNoRecipient"));
      return;
    }
    if (!body.trim()) {
      setError(t("chats.errEmptyBody"));
      return;
    }
    setSending(true);
    setError(null);
    // Append the active signature to the first message of a new conversation
    // (honouring the off / new-chat / always mode chosen in Settings).
    const sig = signatureToAppend(prefs, true);
    const finalBody = sig ? `${body.trim()}\n\n${sig}` : body.trim();
    try {
      const res = await api.compose({
        to: recips.map((r) => ({ address: r.address, name: r.name })),
        subject: subject.trim(),
        body: finalBody,
        bodyHtml: styledBodyHtml(prefs, finalBody),
      });
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("chats.errSendFailed"));
      setSending(false);
    }
  }

  const isDirect = mode === "direct";
  const groupish = mode === "group" || recipients.length >= 2;

  // Direct chat with the recipient chosen — a real, empty chat you just type in
  // (no email form). The first message creates the conversation.
  if (isDirect && recipients.length === 1) {
    const r = recipients[0];
    return (
      <div
        ref={directOverlayRef}
        className="chat-wallpaper fixed inset-x-0 top-0 z-50 flex h-[100dvh] flex-col overflow-hidden"
        style={{ backgroundColor: "var(--chat-bg)" }}
      >
        <div
          className="flex items-center gap-3 px-2 py-2"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <button
            onClick={() => {
              setRecipients([]);
              setError(null);
              setShowSubject(false);
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
            aria-label={t("common.back")}
          >
            <ChevronRight className="h-6 w-6" />
          </button>
          <Avatar name={r.name || r.address} color={avatarColor(r.address)} email={r.address} size={38} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold" dir="auto">
              {r.name || r.address}
            </div>
            <div className="truncate text-[12px]" style={{ color: "var(--muted)" }} dir="ltr">
              {r.address}
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center"
          style={{ color: "var(--muted)" }}
        >
          <MessageSquare className="h-12 w-12" />
          <p className="text-sm">{t("chats.startHint")}</p>
        </div>

        {error && (
          <div
            className="mx-3 mb-2 rounded-lg px-3 py-2 text-center text-xs"
            style={{ background: "#fee2e2", color: "#b91c1c" }}
          >
            {error}
          </div>
        )}

        {showSubject ? (
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={t("chats.subjectPlaceholder")}
            dir="auto"
            autoFocus
            className="w-full bg-transparent px-3 py-2 text-sm outline-none"
            style={{ background: "var(--chat-header)", borderTop: "1px solid var(--border)" }}
          />
        ) : (
          <button
            onClick={() => setShowSubject(true)}
            className="px-3 py-1.5 text-start text-[12px] font-medium"
            style={{ color: "var(--accent)" }}
          >
            + {t("chats.addSubject")}
          </button>
        )}

        <div className="flex items-end gap-2 px-2 py-2" style={{ background: "var(--chat-header)" }}>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (prefs.enterToSend && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder={t("chats.bodyPlaceholder")}
            dir="auto"
            rows={1}
            autoFocus
            className="composer-input max-h-32 flex-1 resize-none rounded-2xl px-3 py-2 text-sm outline-none"
            style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
          />
          <button
            onClick={submit}
            disabled={sending || !body.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
            aria-label={t("chats.send")}
          >
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="flex-1 font-semibold">{groupish ? t("chats.newGroup") : t("chats.newChat")}</span>
        {!isDirect && (
          <button
            onClick={submit}
            disabled={sending}
            className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {t("chats.send")}
          </button>
        )}
      </div>

      <div className="scroll-area flex-1 overflow-y-auto">
        {/* Recipients */}
        <div className="px-3 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-medium" style={{ color: "var(--muted)" }}>
              {t("chats.to")}
            </span>
            {recipients.map((r) => (
              <span
                key={r.address}
                className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px]"
                style={{ background: "var(--chat-header)" }}
                dir="ltr"
              >
                <span dir="auto">{r.name || r.address}</span>
                <button onClick={() => removeRecipient(r.address)} aria-label={t("chats.removeRecipient")}>
                  <X className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
                </button>
              </span>
            ))}
            <input
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  if (input.trim()) {
                    e.preventDefault();
                    commitTyped();
                  }
                } else if (e.key === "Backspace" && !input && recipients.length) {
                  removeRecipient(recipients[recipients.length - 1].address);
                }
              }}
              placeholder={recipients.length ? t("chats.addRecipientMore") : t("chats.recipientPlaceholder")}
              dir="auto"
              className="h-7 min-w-[150px] flex-1 bg-transparent text-sm outline-none"
            />
          </div>
          {recipients.length >= 2 && (
            <div className="mt-1.5 flex items-center gap-1 text-[11px]" style={{ color: "var(--muted)" }}>
              <Users className="h-3.5 w-3.5 shrink-0" />
              {t("chats.groupRecipientsHint", { count: recipients.length })}
            </div>
          )}
          {isDirect && recipients.length === 0 && (
            <div className="mt-1.5 text-[11px]" style={{ color: "var(--muted)" }}>
              {t("chats.pickContact")}
            </div>
          )}
        </div>

        {isDirect ? (
          <>
            {/* Open a chat with a freshly typed address */}
            {typedEmail && !contacts.some((c) => c.email.toLowerCase() === typedEmail) && (
              <button
                onClick={() => addRecipient(typedEmail, null)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-start active:bg-black/5"
                style={{ borderBottom: "1px solid var(--border)" }}
              >
                <div
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                  style={{ background: "var(--chat-header)" }}
                >
                  <Send className="h-4 w-4" style={{ color: "var(--accent)" }} />
                </div>
                <span className="truncate text-[13px] font-medium" dir="ltr">
                  {t("chats.startChatWith", { email: typedEmail })}
                </span>
              </button>
            )}
            {/* Your address book — tap to open the chat */}
            <ul>
              {pickList.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => addRecipient(c.email, c.name)}
                    className="flex w-full items-center gap-3 px-3 py-2 text-start active:bg-black/5"
                  >
                    <Avatar name={c.name} color={c.avatarColor} email={c.email} size={38} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium" dir="auto">
                        {c.name}
                      </div>
                      <div className="truncate text-[12px]" style={{ color: "var(--muted)" }} dir="ltr">
                        {c.email}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            {/* Existing-contact suggestions */}
            {suggestions.length > 0 && (
              <ul style={{ borderBottom: "1px solid var(--border)" }}>
                {suggestions.map((c) => (
                  <li key={c.id}>
                    <button
                      onClick={() => addRecipient(c.email, c.name)}
                      className="flex w-full items-center gap-3 px-3 py-2 text-start active:bg-black/5"
                    >
                      <Avatar name={c.name} color={c.avatarColor} email={c.email} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium" dir="auto">
                          {c.name}
                        </div>
                        <div className="truncate text-[12px]" style={{ color: "var(--muted)" }} dir="ltr">
                          {c.email}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {/* Subject — the group name / topic */}
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={t("chats.subjectGroupPlaceholder")}
              dir="auto"
              className="w-full bg-transparent px-3 py-2.5 text-sm outline-none"
              style={{ borderBottom: "1px solid var(--border)" }}
            />

            {/* Body */}
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("chats.bodyPlaceholder")}
              dir="auto"
              className="min-h-[180px] w-full resize-none bg-transparent px-3 py-3 text-sm outline-none"
            />
          </>
        )}

        {error && (
          <div
            className="mx-3 my-2 rounded-lg px-3 py-2 text-center text-xs"
            style={{ background: "#fee2e2", color: "#b91c1c" }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
