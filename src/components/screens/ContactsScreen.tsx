"use client";

import { useCallbackRef } from "@/components/util/useCallbackRef";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, Search, Loader2, Mail, MailOpen, History, AlertCircle, MessageSquare, MessagesSquare, MessageSquarePlus, Megaphone, Bot, MoreVertical, Pin, Bell, BellOff, Archive, ArchiveRestore, Clock, X, Check, MailX, Bookmark, Star, Users, Pencil, UserPlus, Send, ChevronRight, ArrowUp, Trash2, FolderClosed, Type, Paperclip } from "lucide-react";
import { api } from "@/lib/client/api";
import { openExternal } from "@/lib/client/external-links";
import type { ContactDTO, FolderMessageBodyDTO, FolderMessageDTO, GroupThreadDTO, SearchResultDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { HtmlBody } from "@/components/email/HtmlBody";
import { LinkedText } from "@/components/email/LinkedText";
import { Header } from "@/components/Header";
import { ProfileSheet } from "@/components/ProfileSheet";
import { RenameSheet } from "@/components/RenameSheet";
import { ComposeSheet } from "@/components/ComposeSheet";
import { DraftsSheet } from "@/components/DraftsSheet";
import type { DraftsSpaceEntry } from "@/lib/client/local-first";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SyncBurst, type Burst } from "@/components/SyncBurst";
import { ContactTooltip } from "@/components/ContactTooltip";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useLongPress } from "@/components/util/useLongPress";
import { useBackClose } from "@/components/util/useBackClose";
import { useKeyboardViewport } from "@/components/util/useKeyboardViewport";
import { handleComposerSendKey } from "@/components/util/composerSendKeys";
import { usePullToReveal } from "@/components/util/usePullToReveal";
import { useHasFinePointer } from "@/components/util/useIsDesktop";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { UnreadBadge } from "@/components/ui/UnreadBadge";
import { LinkPending } from "@/components/util/LinkPending";
import { SelectionAction } from "@/components/ui/SelectionBar";
import { SwapSlot } from "@/components/ui/SwapSlot";
import { useMultiSelect } from "@/components/util/useMultiSelect";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { fontFamilyFor, dirFor } from "@/lib/prefs/prefs";
import { composedBodyHtml, htmlToText, textToHtml } from "@/lib/mail/outgoing";
import { ExpandedComposer } from "@/components/screens/ExpandedComposer";
import { AttachInput, AttachStrip, useAttachments } from "@/components/ui/AttachFiles";
import type { TFunction } from "@/lib/i18n";
import { formatListStamp } from "@/lib/client/format";
import { dropContact, dropThread, getInbox, saveInbox } from "@/lib/client/snapshot";
import { toastPending, resolveToast } from "@/lib/client/toast";
import { onUnreadChanged } from "@/lib/client/unread-events";
import { useSyncHealth, canSyncNow, requestManualRetry } from "@/lib/client/sync-health";
import { useAccount } from "@/components/screens/AccountContext";
import { warmInbox } from "@/lib/client/warm";
import { avatarColor, contactMatchesQuery, displayNameFor, groupMatchesQuery } from "@/lib/utils";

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

// We stash the active filter tab in history.state under this key (mobile only).
// Living in history is what lets the device Back walk filter→"all" reliably (the
// entry is created during the tab tap, so the browser honours it as a Back stop)
// and survive both a Back-from-chat remount and a page reload.
const TAB_STATE_KEY = "__chatsTab";

function tabFromHistoryState(): TabKey {
  if (typeof window === "undefined") return "all";
  const k = window.history.state?.[TAB_STATE_KEY];
  return typeof k === "string" && TABS.some((t) => t.key === k) ? (k as TabKey) : "all";
}

// Heights for the pull-to-reveal stack at the top of the chat list: the folder
// drawer (Archive / Starred / Spam / Trash) and the sync spinner strip that the
// second-detent pull (past the open drawer) holds open while a sync runs.
const DRAWER_H = 74;
const SYNC_STRIP_H = 44;

export function ContactsScreen({
  accountEmail: accountEmailProp,
  displayName: displayNameProp,
  isAdmin: isAdminProp,
  lastSyncAt: lastSyncAtProp,
  paneMode = false,
  activeContactId,
}: {
  // All four are optional: the routed page omits them and they come from context
  // (AccountProvider in ChatsShell), so the page needs no server session fetch — the
  // change that makes /chats navigation instant. The desktop panes still pass them.
  accountEmail?: string;
  displayName?: string | null;
  isAdmin?: boolean;
  lastSyncAt?: number | null;
  // When rendered as the full-list pane of the desktop shell, fill the pane
  // instead of centering as a phone-width column. Mobile leaves this false.
  paneMode?: boolean;
  // The contact whose conversation is open in the adjacent pane (desktop only).
  // Its row gets the persistent "active" highlight so the open chat stays
  // anchored. Undefined on mobile and at the bare list, where nothing is open.
  activeContactId?: string;
}) {
  // Resolve account fields from the prop (desktop panes) or, when omitted (the routed
  // page), from context — see AccountContext.
  const ctxAccount = useAccount();
  const accountEmail = accountEmailProp ?? ctxAccount.email;
  const displayName = displayNameProp ?? ctxAccount.displayName;
  const isAdmin = isAdminProp ?? ctxAccount.isAdmin;
  const lastSyncAt = lastSyncAtProp ?? ctxAccount.lastSyncAt;
  const router = useRouter();
  const { prefs, locale, t } = usePrefs();
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<TabKey>("all");
  // The horizontally-scrollable tab row. Whenever the active tab changes — by tap
  // or by swiping the list sideways — we scroll the row so the selected pill stays
  // fully visible (Telegram-style), centering it when there's room.
  const tabRowRef = useRef<HTMLDivElement>(null);
  // "Saved Messages" is the chat with yourself — the contact whose address is your
  // own. We surface it as a dedicated pinned row (below Archive) and keep it out of
  // the normal list, so it never appears twice.
  const selfLc = accountEmail.trim().toLowerCase();
  const [openingSaved, setOpeningSaved] = useState(false);
  async function openSavedMessages() {
    if (openingSaved) return;
    setOpeningSaved(true);
    try {
      const { contactId } = await api.savedMessages();
      router.push(`/chats/${contactId}`);
    } catch {
      setOpeningSaved(false);
    }
  }

  // Drafts SPACE — every unsent draft in the real mailbox (reply + new-conversation),
  // surfaced as a dedicated pinned row → overlay, so a draft that would BE a whole new
  // conversation finally has a home in the chat list (never a fake "sent" bubble).
  const [draftsSpace, setDraftsSpace] = useState<DraftsSpaceEntry[]>([]);
  const [draftsSheetOpen, setDraftsSheetOpen] = useState(false);
  const [draftCompose, setDraftCompose] = useState<DraftsSpaceEntry | null>(null);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState<DraftsSpaceEntry | null>(null);
  const reloadDrafts = (force = false) => {
    void api
      .getDraftsSpace(force)
      .then(setDraftsSpace)
      .catch(() => {});
  };
  useEffect(() => {
    reloadDrafts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountEmail]);
  // Discard a draft: dialog closed and row gone at once, a progress toast carries
  // the mailbox delete, and a failure re-reads to put the draft back.
  function deleteSpaceDraft(d: DraftsSpaceEntry) {
    setConfirmDeleteDraft(null);
    setDraftsSpace((prev) => prev.filter((x) => !(x.mailbox === d.mailbox && x.uid === d.uid)));
    const toastId = toastPending(t("delete.working"));
    void api
      .discardShelfDraft(d.mailbox, d.uid)
      .then(() => resolveToast(toastId, "success", t("chat.deletedOne")))
      .catch(() => {
        resolveToast(toastId, "warning", t("chat.shelf.deleteFailed"));
        reloadDrafts(true); // restore the row if the delete didn't take
      });
  }

  // Set while we're waiting for the history pop that selectTab fires to leave a
  // filter bucket for "all". That pop is ours, but the entry it lands on might not
  // be: every overlay and transient mode (the multi-select bar, sheets) parks a
  // useBackClose sentinel above ours, and one closed from the UI rather than by a
  // Back press deliberately leaves its entry behind — only a real Back consumes it.
  // The pop then eats that stale entry instead of ours, and the popstate reconcile
  // below re-reads the tab from the entry underneath, which still names the filter
  // we just asked to leave — so the tab snapped straight back ("I drag to 'all' and
  // it kicks me to the previous tab, but it sorts itself out after a few seconds":
  // the extra presses were eating the stale entries one by one). When WE asked for
  // the pop we already know where we're going, so our intent wins over whatever
  // entry we happen to land on.
  const leavingFilterRef = useRef(false);

  // Switch the active filter tab. The device Back must walk a filter tab back to
  // "all" (and only leave from "all") — and crucially it must do so RELIABLY on
  // mobile. The hard-won lesson: a history entry pushed without a user gesture
  // (e.g. from an effect, or from inside a popstate handler) is SKIPPED by the
  // browser's anti-back-trap heuristic on a real Back press, so it can't hold the
  // line — that's what kept ejecting people straight out of the app. The fix is to
  // park the active tab in history.state DURING this very tap (a genuine user
  // gesture), which the browser keeps as a real Back stop. Back is then purely
  // native: it pops that entry, popstate reads the new state, the tab follows. No
  // re-pushing from popstate anywhere.
  function selectTab(key: TabKey) {
    if (key === tab) return;
    setTab(key);
    // Desktop: the tab is just a local filter of the shell's leading pane; the
    // browser Back must stay free to navigate the chat spine, so never touch
    // history here — persist as a lightweight preference instead.
    if (paneMode) {
      try {
        sessionStorage.setItem("chats:tab", key);
      } catch {
        /* storage unavailable (private mode) — tab just won't persist */
      }
      return;
    }
    const cur = window.history.state ?? {};
    const atFilterDepth = typeof cur[TAB_STATE_KEY] === "string";
    if (key === "all") {
      // Leaving the filter bucket: pop the parked entry so we're back at the base.
      // We've already set the tab for instant paint, so the reconcile has nothing
      // left to decide — flag the pop as ours so it doesn't overrule us off a stale
      // entry (see leavingFilterRef).
      if (atFilterDepth) {
        leavingFilterRef.current = true;
        window.history.back();
      }
    } else if (!atFilterDepth) {
      // "all" → a filter bucket: park ONE gesture-made Back stop. A device Back
      // here pops it and returns to "all".
      window.history.pushState({ ...cur, [TAB_STATE_KEY]: key }, "");
    } else {
      // filter → another filter: swap in place, keeping just the one Back stop.
      window.history.replaceState({ ...cur, [TAB_STATE_KEY]: key }, "");
    }
  }

  // Keep the active tab on screen: when the tab changes — by tap or by swiping the
  // list sideways — center the selected pill in the row. inline:"center" is
  // RTL-correct (we render Hebrew right-to-left); block:"nearest" leaves the page's
  // vertical scroll untouched since the row is always visible.
  useEffect(() => {
    const row = tabRowRef.current;
    if (!row) return;
    const i = TABS.findIndex((tb) => tb.key === tab);
    const pill = row.children[i] as HTMLElement | undefined;
    pill?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [tab]);
  const [menuContact, setMenuContact] = useState<ContactDTO | null>(null);
  // The contact whose custom name (alias) is being edited (null = sheet closed).
  const [renameContact, setRenameContact] = useState<ContactDTO | null>(null);
  // The group whose actions sheet is open, and the one whose alias is being
  // edited — the group-row counterparts to the contact state above.
  const [menuGroup, setMenuGroup] = useState<GroupThreadDTO | null>(null);
  const [renameGroup, setRenameGroup] = useState<GroupThreadDTO | null>(null);
  // The contact / group pending a delete-confirmation (null = no dialog). There's no
  // busy flag: confirming closes the dialog at once, drops the row optimistically and
  // hands the purge to a progress toast, so the app stays usable meanwhile.
  const [deleteContactTarget, setDeleteContactTarget] = useState<ContactDTO | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<GroupThreadDTO | null>(null);

  // Telegram-style multi-select over the chat list: long-press a row to enter,
  // tap to add/remove, then act on the whole selection (mark read/unread, mute,
  // archive, delete). Kind-aware — each selected row remembers whether it's a
  // contact (contactState / deleteContact) or a group (threadState / deleteThread)
  // so the "all" tab can mix both and every bulk action still dispatches each row
  // to the right API. Cleared whenever the tab or the search changes.
  type SelectKind = "contact" | "group";
  const select = useMultiSelect<SelectKind>();
  const selectMode = select.active;
  const selectedIds = select.selected;
  const exitSelect = select.exit;
  const enterSelect = (id: string, kind: SelectKind = "contact") => select.enter(id, kind);
  const toggleSelect = (id: string, kind: SelectKind = "contact") => select.toggle(id, kind);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  // Leaving the current bucket (tab switch or a search) drops the selection — its
  // ids belong to the list we're leaving, so carrying them over would be wrong.
  useEffect(() => {
    exitSelect();
  }, [tab, search, exitSelect]);
  const [showStarred, setShowStarred] = useState(false);
  const [showSpam, setShowSpam] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  // Desktop folders affordance: a mouse can't pull-to-reveal the folder drawer, so
  // a button in the header opens the same folders as a menu. `finePointer` shows it
  // only for mouse/trackpad; touch keeps the pull gesture.
  const finePointer = useHasFinePointer();
  const [foldersMenuOpen, setFoldersMenuOpen] = useState(false);
  const foldersBtnRef = useRef<HTMLButtonElement>(null);
  // Desktop: Ctrl/Cmd+K jumps to the search box (standard chat-app shortcut).
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // A sync kicked off by pulling past the open folder drawer (the second detent).
  // Drives the held spinner strip under the tabs until the sync settles.
  const [pullSync, setPullSync] = useState(false);
  // New-conversation flow: a FAB → a tiny menu → the compose overlay. "direct"
  // opens a 1:1 (with a new or existing contact); "group" starts a group chat.
  const [compose, setCompose] = useState<null | "menu" | "direct" | "group">(null);
  // A typed-but-unknown email the user chose to start a chat with from search.
  const [directSeed, setDirectSeed] = useState<string | null>(null);
  const [msgResults, setMsgResults] = useState<SearchResultDTO[]>([]);
  const [searchingMsgs, setSearchingMsgs] = useState(false);
  // A failed message search must NOT look like "no results" — track it apart from
  // an empty result set so we can offer a retry instead of a misleading empty note.
  const [msgSearchError, setMsgSearchError] = useState(false);
  const [msgRetry, setMsgRetry] = useState(0);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [remoteMore, setRemoteMore] = useState(false);
  const [confirmSearchAll, setConfirmSearchAll] = useState(false);
  const [booting, setBooting] = useState(true);
  // Flips true once the FULL contact/group list has landed from the network (the
  // instant snapshot only holds the top few chats). Scroll-restore waits for this
  // so a saved offset isn't clamped against the tiny snapshot's short height.
  const [listHydrated, setListHydrated] = useState(false);
  // The initial list load failed AND there was nothing cached to show — so the
  // empty space is a failure, not a genuinely empty mailbox. Offer a retry.
  const [bootError, setBootError] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Show the "back to top" button once the list is scrolled well down.
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  // Client circuit-breaker health: open after repeated sync failures (incl. silent
  // background polls), so we can show an honest "trouble updating" strip + retry
  // instead of leaving the user staring at a stale list with no signal.
  const syncHealth = useSyncHealth();
  // While the breaker is backing off, tick once a second so the trouble strip can
  // show a live "retry in Ns" countdown (sets expectations, so the user waits the
  // backoff out instead of mashing retry). Runs only while open — idle otherwise.
  const [, setRetryTick] = useState(0);
  useEffect(() => {
    if (!syncHealth.open || syncHealth.retryAt <= Date.now()) return;
    const id = setInterval(() => setRetryTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [syncHealth.open, syncHealth.retryAt]);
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

  // While multi-selecting, Back leaves selection mode before it would exit the
  // inbox — mirroring the ✕ in the selection bar (same as ThreadsScreen).
  useBackClose(exitSelect, selectMode);

  // Reflect the device Back/Forward onto the visible tab. On mobile a filter tab
  // lives as a real (gesture-made) history entry, so a Back pops it and lands on
  // the "all" base — read the new state and follow it. We only READ here and never
  // push, so this can't fight the browser (the old approach re-pushed a guard entry
  // from inside popstate, which mobile browsers drop — that was the eject bug).
  // From "all" there is no entry to pop, so Back leaves the app natively: the
  // unreliable "press Back twice to exit" hint is gone (it can't be made to work on
  // the web — a Back press grants no user gesture, so its re-armed entry is skipped).
  useEffect(() => {
    if (paneMode) return; // desktop: tabs are local; Back walks the chat spine
    const onPop = () => {
      // Our own filter → "all" pop: the tab is already set, and the entry we landed
      // on may be a stale one still naming the tab we just left. Don't re-read it.
      if (leavingFilterRef.current) {
        leavingFilterRef.current = false;
        return;
      }
      setTab(tabFromHistoryState());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [paneMode]);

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
    if (search || booting || selectMode) return; // swipe-nav only on the plain, settled list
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
  // Switch to `next` with the slide-in flourish: the incoming tab enters from the
  // edge the gesture was heading toward (`dx < 0` → from the inline-end). Shared by
  // the touch swipe (below) and the desktop trackpad swipe (wheel handler).
  const slideToTab = useCallbackRef((next: TabKey, dx: number) => {
    const w = listRef.current?.clientWidth ?? 320;
    const enterFrom = dx < 0 ? w : -w;
    selectTab(next);
    setSliding(false);
    setDrag(enterFrom);
    requestAnimationFrame(() => {
      setSliding(true);
      setDrag(0);
    });
  });

  function onSwipeEnd() {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s || s.mode !== "swipe") return;
    const w = listRef.current?.clientWidth ?? 320;
    const trigger = Math.max(56, w * 0.22);
    const dx = dragXRef.current;
    const next = Math.abs(dx) >= trigger ? tabAfterDrag(dx) : null;
    if (next) {
      slideToTab(next, dx);
    } else if (dx !== 0) {
      // Below the threshold — spring back to where we started.
      setSliding(true);
      setDrag(0);
    }
  }

  // Desktop: a horizontal trackpad swipe over the list steps between tabs, the
  // mouse-world twin of the touch swipe. We listen natively (non-passive) so we can
  // preventDefault and suppress the browser's horizontal back-swipe; an accumulator
  // + short cooldown stop inertial momentum from skipping several tabs at once.
  const wheelRef = useRef({ accum: 0, last: 0, cooling: false });
  useEffect(() => {
    const el = listRef.current;
    if (!el || search || booting || selectMode) return; // mirror the touch gating
    const st = wheelRef.current;
    function onWheel(e: WheelEvent) {
      // Only a clearly horizontal gesture counts; vertical scrolling is left alone.
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - st.last > 160) st.accum = 0; // separate flicks don't add up
      st.last = now;
      if (st.cooling) return;
      st.accum += e.deltaX;
      if (Math.abs(st.accum) < 90) return;
      // Wheel delta is opposite to a finger drag: swiping content toward the next
      // tab reports deltaX one way, which equals a touch dx of the other sign.
      const dx = -st.accum;
      const next = tabAfterDrag(dx);
      st.accum = 0;
      if (!next) return;
      slideToTab(next, dx);
      st.cooling = true;
      setTimeout(() => {
        st.cooling = false;
      }, 420);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // tabAfterDrag depends on tab/isRTL (in deps) so the captured closure stays
    // current; slideToTab is a stable callback ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isRTL, search, booting, selectMode]);

  // Desktop: click-and-drag the list left/right with the MOUSE to step between
  // tabs — the same rubber-band gesture as a finger swipe. Handled via pointer
  // events filtered to `mouse` so the existing touch path (and pens) are untouched.
  // The gesture only "arms" once it's clearly horizontal, so a plain click still
  // navigates; a completed drag suppresses the trailing click so it never opens the
  // row it ended on.
  const mouseDragRef = useRef<{
    x: number;
    y: number;
    mode: "none" | "swipe" | "scroll";
    pointerId: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  function onMouseSwipeStart(e: React.PointerEvent) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if (search || booting || selectMode) return;
    suppressClickRef.current = false; // a fresh press starts clean
    mouseDragRef.current = { x: e.clientX, y: e.clientY, mode: "none", pointerId: e.pointerId };
  }
  function onMouseSwipeMove(e: React.PointerEvent) {
    const s = mouseDragRef.current;
    if (!s || e.pointerType !== "mouse") return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.mode === "none" && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
      // Lock in: a clearly horizontal drag is a tab swipe; otherwise we bow out and
      // leave the press alone (text selection / nothing).
      s.mode = Math.abs(dx) > Math.abs(dy) * 1.3 ? "swipe" : "scroll";
      if (s.mode === "swipe") {
        setSliding(false);
        document.body.classList.add("dragging-x");
        try {
          (e.currentTarget as Element).setPointerCapture(s.pointerId);
        } catch {
          /* capture unsupported — moves still arrive while the button is held */
        }
      }
    }
    if (s.mode === "swipe") {
      e.preventDefault();
      const w = listRef.current?.clientWidth ?? 320;
      // Rubber-band at the ends (no tab that way), exactly like the touch swipe.
      const resist = tabAfterDrag(dx) ? 1 : 0.25;
      setDrag(Math.max(-w, Math.min(w, dx * resist)));
    }
  }
  function onMouseSwipeEnd(e: React.PointerEvent) {
    const s = mouseDragRef.current;
    if (!s || e.pointerType !== "mouse") return;
    mouseDragRef.current = null;
    try {
      (e.currentTarget as Element).releasePointerCapture(s.pointerId);
    } catch {
      /* already released */
    }
    if (s.mode !== "swipe") return;
    document.body.classList.remove("dragging-x");
    // A drag just happened — swallow the click it would otherwise fire on release.
    suppressClickRef.current = true;
    const w = listRef.current?.clientWidth ?? 320;
    const trigger = Math.max(56, w * 0.22);
    const dx = dragXRef.current;
    const next = Math.abs(dx) >= trigger ? tabAfterDrag(dx) : null;
    if (next) {
      slideToTab(next, dx);
    } else if (dx !== 0) {
      setSliding(true);
      setDrag(0);
    }
  }
  // Eat the single click that trails a completed drag (capture phase, so it never
  // reaches a row's <Link>). A stale flag is cleared on the next press, above.
  function onListClickCapture(e: React.MouseEvent) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  }

  const reload = useCallbackRef(async () => {
    const [{ contacts }, { groups }] = await Promise.all([api.contacts(), api.groups()]);
    setContacts(contacts);
    setGroups(groups);
    saveInbox(accountEmail, contacts, groups);
  });

  // Retry the initial list load after a boot failure (no cache + offline/error).
  const retryBoot = useCallbackRef(async () => {
    setBootError(false);
    setBooting(true);
    try {
      await reload();
    } catch {
      setBootError(true);
    } finally {
      setBooting(false);
    }
  });

  // Kick off the sync flourish over the list. A real downpour of envelopes when
  // mail actually arrived (scaled to how much); a quiet light-sweep when a manual
  // refresh found nothing. Background polls with nothing new stay silent, and the
  // whole thing is opt-out via prefs — the status pill is the honest signal.
  //
  // `count` is ALWAYS the unread-arrivals number, never the sync's raw newCount:
  // rows also land for mail the user SENT from another client (their Sent copies)
  // and for mail they already read elsewhere, and raining envelopes at someone for
  // their own outgoing mail is just wrong. The pill keeps reporting the honest
  // "N messages added to the app".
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
      const { newCount, unreadArrivals } = await api.sync();
      await reload();
      setStatus(newCount > 0 ? t("chats.added", { count: newCount }) : t("chats.allUpToDate"));
      fireBurst(unreadArrivals, opts?.manual ?? false);
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.syncFailed"));
    } finally {
      setSyncing(false);
    }
  });

  // The second-detent gesture: pull past the already-open folder drawer to sync.
  // The spinner strip stays until the sync settles (success or failure).
  const firePullSync = useCallbackRef(() => {
    if (syncing) return;
    setPullSync(true);
    Promise.resolve(runSync(t("chats.syncing"), { manual: true })).finally(() => setPullSync(false));
  });

  // User tapped the "trouble updating" strip: close the breaker so the attempt runs
  // now (instead of waiting out the backoff) and kick a manual sync.
  const manualRetry = useCallbackRef(() => {
    if (syncing) return;
    requestManualRetry();
    void runSync(t("chats.syncing"), { manual: true });
  });

  // Background polling: quietly pull new mail while the list is open and visible.
  // canSyncNow() gates the circuit breaker — after repeated failures the poll backs
  // off (serving the OPFS cache) instead of firing a doomed relay call every tick;
  // the honest "trouble updating" strip + retry below covers the user-visible side.
  const pollingRef = useCallbackRef(async () => {
    if (syncing || loadingOlder || document.visibilityState !== "visible" || !canSyncNow()) return;
    try {
      const { newCount, unreadArrivals } = await api.sync();
      await reload();
      if (newCount > 0) {
        setStatusError(false);
        setStatus(t("chats.added", { count: newCount }));
        fireBurst(unreadArrivals, false);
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

  // Adopt the right tab on mount (kept "all" for SSR to avoid a hydration mismatch,
  // adjusted on the client). On mobile it lives in history.state — so Back from a
  // chat, which remounts this screen on the parked filter entry, restores that
  // bucket, and a reload keeps it too. On desktop it's a local sessionStorage pref.
  useEffect(() => {
    if (paneMode) {
      try {
        const saved = sessionStorage.getItem("chats:tab");
        if (saved && TABS.some((t) => t.key === saved)) setTab(saved as TabKey);
      } catch {
        /* storage unavailable */
      }
    } else {
      setTab(tabFromHistoryState());
    }
  }, [paneMode]);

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
          setBootError(false);
          setListHydrated(true);
          saveInbox(accountEmail, contacts, groups);
          // Preload the first thread of each top chat in the background so they
          // open instantly and survive a connection drop.
          void warmInbox(accountEmail, contacts, groups);
        }
      } catch {
        // With a snapshot on screen, keep it (sync will reconcile). With nothing
        // cached, an empty list would masquerade as "no contacts" — flag the
        // failure so the user gets a retry instead.
        if (alive && !snap) setBootError(true);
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

  // Live-repaint a contact's unread count when the open chat marks one of its topics
  // read: on desktop this list stays mounted beside the conversation, so without
  // this the contact's badge keeps showing the old count until the next sync.
  useEffect(
    () =>
      onUnreadChanged((c) => {
        setContacts((prev) =>
          prev.map((ct) => (ct.id === c.contactId ? { ...ct, unreadCount: c.contactUnread } : ct)),
        );
        // A group IS one conversation, so its badge tracks the opened thread itself.
        setGroups((prev) =>
          prev.map((g) =>
            g.threadId === c.threadId ? { ...g, unreadCount: c.threadUnread } : g,
          ),
        );
      }),
    [],
  );

  // Debounced message search: as the query grows past 1 char, search the whole
  // mailbox (not just contact names) and show matching messages below.
  useEffect(() => {
    const q = search.trim();
    setRemoteNote(null);
    setRemoteMore(false);
    if (q.length < 2) {
      setMsgResults([]);
      setSearchingMsgs(false);
      setMsgSearchError(false);
      return;
    }
    setSearchingMsgs(true);
    setMsgSearchError(false);
    const handle = setTimeout(async () => {
      try {
        const { results } = await api.searchMessages(q);
        setMsgResults(results);
        setMsgSearchError(false);
      } catch {
        // Don't blank the list to a misleading "no results" — flag the failure so
        // the UI shows a retry affordance instead.
        setMsgSearchError(true);
      } finally {
        setSearchingMsgs(false);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [search, msgRetry]);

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

  // The main list mirrors the real Inbox: show only conversations in the Inbox
  // (inInbox) and not still-snoozed; everything else lives under Archived. A
  // search reveals everything so an archived/snoozed chat is always findable.
  // Contact tabs show only contacts you talk to 1:1 (hasDirect); a contact who
  // exists only inside a group surfaces under the Groups tab, not here.
  const visibleBase = useMemo(() => {
    const now = Date.now();
    return contacts.filter(
      (c) =>
        c.hasDirect &&
        c.inInbox &&
        !(c.snoozedUntil != null && c.snoozedUntil > now) &&
        c.email.toLowerCase() !== selfLc,
    );
  }, [contacts, selfLc]);

  // The self-contact (if any messages-to-self exist yet) — drives the pinned
  // Saved Messages row's snippet/time. Null until the first note is saved.
  const selfContact = useMemo(
    () => contacts.find((c) => c.email.toLowerCase() === selfLc) ?? null,
    [contacts, selfLc],
  );

  // The Inbox groups — the default Groups-tab population (a search still reveals
  // archived ones below, so they're always findable again).
  const liveGroups = useMemo(() => groups.filter((g) => g.inInbox), [groups]);

  // Archived = out of the Inbox (the new "ארכיון" area). 1:1 contacts + groups.
  const archivedContacts = useMemo(
    () => contacts.filter((c) => c.hasDirect && !c.inInbox && c.email.toLowerCase() !== selfLc),
    [contacts, selfLc],
  );
  const archivedGroups = useMemo(() => groups.filter((g) => !g.inInbox), [groups]);
  const archivedCount = archivedContacts.length + archivedGroups.length;
  const [showArchived, setShowArchived] = useState(false);

  // The folder drawer is hidden above the top of the list and revealed ONLY by a
  // deliberate overscroll pull (touch) / trackpad overscroll (wheel) — a plain
  // scroll-to-top never shows it. Pull past the open drawer (second detent) → sync.
  const {
    reveal: drawerReveal,
    snapping: drawerSnapping,
    collapse: collapseArchive,
    over: drawerOver,
    overArmed: syncArmed,
  } = usePullToReveal({
    scrollRef: listRef,
    height: DRAWER_H,
    enabled: !booting && !search.trim(),
    overpull: { max: 64, threshold: 44, onFire: () => firePullSync() },
  });
  // Remember each tab's scroll position so returning from a chat — or hopping
  // back to a tab — lands where you left off instead of snapping to the top
  // (Next's App Router only restores the *window*, not this inner panel). Also
  // drives the "back to top" button once the list is scrolled well down. Keyed
  // per tab in sessionStorage (survives Back/forward within the tab).
  useEffect(() => {
    const el = listRef.current;
    if (!el || booting) return;
    const storeKey = `scroll:chats:${tab}`;

    let saved = 0;
    try {
      saved = Number(sessionStorage.getItem(storeKey)) || 0;
    } catch {
      /* storage unavailable — position just won't persist */
    }
    setShowScrollTop(saved > 600);

    let saveFrame = 0;
    const onScroll = () => {
      const v = el.scrollTop > 600;
      setShowScrollTop((prev) => (prev === v ? prev : v));
      cancelAnimationFrame(saveFrame);
      saveFrame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(storeKey, String(el.scrollTop));
        } catch {
          /* ignore */
        }
      });
    };

    // Attach the save-listener only AFTER we've restored — otherwise the
    // programmatic scrollTop set below fires a `scroll` event whose (possibly
    // clamped) value overwrites the good saved offset.
    let saveAttached = false;
    const attachSave = () => {
      if (saveAttached) return;
      saveAttached = true;
      el.addEventListener("scroll", onScroll, { passive: true });
    };

    // Restore the saved position — but the list paints in two waves (a 5-row
    // snapshot, then the full network list), and setting scrollTop against the
    // short snapshot would clamp near the top. So re-apply each frame until the
    // content is finally tall enough to honour the offset (or we give up), then
    // start persisting.
    let restoreFrame = 0;
    let cancelled = false;
    if (saved <= 0) {
      attachSave();
    } else {
      let tries = 0;
      const MAX_TRIES = 90; // ~1.5s at 60fps — covers a slow full-list fetch
      const tryRestore = () => {
        if (cancelled) return;
        const node = listRef.current;
        if (!node) return;
        const maxTop = node.scrollHeight - node.clientHeight;
        node.scrollTop = Math.min(saved, Math.max(0, maxTop));
        if (maxTop < saved && tries < MAX_TRIES) {
          tries++;
          restoreFrame = requestAnimationFrame(tryRestore);
        } else {
          attachSave();
        }
      };
      restoreFrame = requestAnimationFrame(tryRestore);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(restoreFrame);
      cancelAnimationFrame(saveFrame);
      if (saveAttached) el.removeEventListener("scroll", onScroll);
    };
  }, [tab, booting, listHydrated]);

  // Re-collapse when switching tabs (a revealed drawer shouldn't bleed across
  // tabs). Opening a folder overlay deliberately does NOT collapse it — returning
  // back leaves the drawer exactly as we left it: open.
  useEffect(() => {
    collapseArchive();
  }, [tab, collapseArchive]);
  // …and whenever the app/tab regains focus (returning from a chat or another app
  // shouldn't leave it hanging open).
  useEffect(() => {
    const onShow = () => collapseArchive();
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [collapseArchive]);

  const counts = useMemo(() => {
    const c = {
      all: visibleBase.length + liveGroups.length,
      person: 0,
      group: liveGroups.length,
      channel: 0,
      bot: 0,
    };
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
    const base = q ? groups.filter((g) => groupMatchesQuery(g, q)) : liveGroups;
    // Strictly newest-first (groups have no pin). Sorting explicitly — not relying
    // on the server order — keeps a just-bumped group at the top after an optimistic
    // update, without a reload. Matches the contacts list.
    return [...base].sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
  }, [groups, liveGroups, search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    // The self-contact lives only in its dedicated pinned Saved Messages row, so
    // keep it out of both the normal list and search results.
    let list = (q ? contacts : visibleBase).filter((c) => c.email.toLowerCase() !== selfLc);
    // While searching, span every bucket — the message results below are already
    // mailbox-wide, so tab-scoping the contact matches would only hide hits.
    if (!q && tab !== "all") list = list.filter((c) => c.senderType === tab);
    if (q) {
      list = list.filter((c) => contactMatchesQuery(c, q));
    }
    // Pinned first, then strictly newest-first by last message (WhatsApp/Telegram
    // order). Sorting explicitly on lastMessageAt — rather than leaning on the
    // server's order via a stable sort — means an optimistic local update (e.g. a
    // reply that just bumped a long-dormant chat) jumps the row to the top
    // immediately, without waiting for a reload. Mirrors ContactsRail.
    return [...list].sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0),
    );
  }, [contacts, visibleBase, search, tab, selfLc]);

  // The "all" tab is the whole mailbox — people AND groups, interleaved by recency
  // (WhatsApp/Telegram style) so a group never hides behind its dedicated tab.
  // Pinned contacts ride to the top (groups have no pin); the rest sort newest-first.
  type AllItem = { kind: "contact"; c: ContactDTO } | { kind: "group"; g: GroupThreadDTO };
  const allItems = useMemo<AllItem[]>(() => {
    const items: AllItem[] = [
      ...filtered.map((c) => ({ kind: "contact" as const, c })),
      ...filteredGroups.map((g) => ({ kind: "group" as const, g })),
    ];
    return items.sort((a, b) => {
      const ap = a.kind === "contact" ? Number(a.c.pinned) : 0;
      const bp = b.kind === "contact" ? Number(b.c.pinned) : 0;
      const at = a.kind === "contact" ? a.c.lastMessageAt ?? 0 : a.g.lastMessageAt ?? 0;
      const bt = b.kind === "contact" ? b.c.lastMessageAt ?? 0 : b.g.lastMessageAt ?? 0;
      return bp - ap || bt - at;
    });
  }, [filtered, filteredGroups]);

  // As soon as the search box looks like an email that isn't already a contact,
  // offer to open a chat with that address (assuming @gmail.com on a bare "@").
  const searchEmail = emailCandidate(search);
  const searchEmailKnown =
    searchEmail !== null && contacts.some((c) => c.email.toLowerCase() === searchEmail);

  // address → custom alias, so message-search results that reference a renamed
  // contact show the same name as the rest of the app.
  const aliasByEmail = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of contacts) if (c.customName) m.set(c.email.toLowerCase(), c.customName);
    return m;
  }, [contacts]);
  const aliasFor = (email: string | null | undefined): string | null =>
    email ? aliasByEmail.get(email.toLowerCase()) ?? null : null;

  async function applyState(
    contactId: string,
    patch: {
      pinned?: boolean;
      muted?: boolean;
      archived?: boolean;
      seen?: boolean;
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
              // Archive moves it out of the Inbox (and back) — flip inInbox too so
              // the row jumps to/from the Archived area at once (reload reconciles).
              inInbox: patch.archived !== undefined ? !patch.archived : c.inInbox,
              // Read clears the badge; unread leaves one reminder dot (count = 1).
              unreadCount:
                patch.seen !== undefined ? (patch.seen ? 0 : 1) : c.unreadCount,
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
      // Reconcile the optimistic change back to the server truth — but a failing
      // reload (e.g. still offline) must not throw an unhandled rejection and
      // leave the wrong value stuck; the next sync will reconcile.
      try {
        await reload();
      } catch {
        /* keep the error note; a later sync reconciles */
      }
    }
  }

  // The group counterpart to applyState: groups carry only mute / archive / alias
  // (the 🟡 local layer via threadState) — no pin or snooze. Same optimistic-then-
  // reconcile shape.
  async function applyGroupState(
    threadId: string,
    patch: { muted?: boolean; archived?: boolean; seen?: boolean; customName?: string | null },
  ) {
    setMenuGroup(null);
    setGroups((prev) =>
      prev.map((g) =>
        g.threadId === threadId
          ? {
              ...g,
              muted: patch.muted ?? g.muted,
              archived: patch.archived ?? g.archived,
              // Mirror the real Inbox move so the group jumps to/from Archived now.
              inInbox: patch.archived !== undefined ? !patch.archived : g.inInbox,
              // Read clears the badge; unread leaves one reminder dot (count = 1).
              unreadCount:
                patch.seen !== undefined ? (patch.seen ? 0 : 1) : g.unreadCount,
              customName:
                patch.customName !== undefined ? patch.customName : g.customName,
            }
          : g,
      ),
    );
    try {
      await api.threadState(threadId, patch);
      await reload();
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.actionFailed"));
      // Reconcile the optimistic change back to the server truth — but a failing
      // reload (e.g. still offline) must not throw an unhandled rejection and
      // leave the wrong value stuck; the next sync will reconcile.
      try {
        await reload();
      } catch {
        /* keep the error note; a later sync reconciles */
      }
    }
  }

  // ── Bulk actions over the current multi-selection ───────────────────────────
  // One code path for both kinds: on the Groups tab the ids are group threadIds
  // (threadState / deleteThread); everywhere else they're contact ids
  // (contactState / deleteContact). Optimistic, then reconciled by a reload.

  // Apply a state patch (mark read/unread, mute, archive) to every selected row.
  async function bulkApply(patch: { muted?: boolean; archived?: boolean; seen?: boolean }) {
    const entries = [...selectedIds]; // [id, kind][] — may mix both kinds on "all"
    if (entries.length === 0) return;
    setGroups((prev) =>
      prev.map((g) =>
        selectedIds.get(g.threadId) === "group"
          ? {
              ...g,
              muted: patch.muted ?? g.muted,
              archived: patch.archived ?? g.archived,
              inInbox: patch.archived !== undefined ? !patch.archived : g.inInbox,
              unreadCount: patch.seen !== undefined ? (patch.seen ? 0 : 1) : g.unreadCount,
            }
          : g,
      ),
    );
    setContacts((prev) =>
      prev.map((c) =>
        selectedIds.get(c.id) === "contact"
          ? {
              ...c,
              muted: patch.muted ?? c.muted,
              archived: patch.archived ?? c.archived,
              inInbox: patch.archived !== undefined ? !patch.archived : c.inInbox,
              unreadCount: patch.seen !== undefined ? (patch.seen ? 0 : 1) : c.unreadCount,
            }
          : c,
      ),
    );
    exitSelect();
    await Promise.allSettled(
      entries.map(([id, kind]) =>
        kind === "group" ? api.threadState(id, patch) : api.contactState(id, patch),
      ),
    );
    // Reconcile from the server (an archive move / single-dot unread can't be
    // perfectly predicted locally). A failing reload is non-fatal — a later sync
    // heals it — so swallow it rather than throw an unhandled rejection.
    try {
      await reload();
    } catch {
      /* keep the optimistic view; the next sync reconciles */
    }
  }

  // Delete every selected chat/group: the rows leave the list the moment the user
  // confirms, and a progress toast follows the purge. A partial failure is reported
  // honestly and reconciled by a reload (the local rows survive a failed purge).
  async function bulkDelete() {
    const entries = [...selectedIds]; // [id, kind][] — may mix both kinds on "all"
    if (entries.length === 0) return;
    const pickedGroups = new Set(entries.filter(([, k]) => k === "group").map(([id]) => id));
    const pickedContacts = new Set(entries.filter(([, k]) => k !== "group").map(([id]) => id));
    setConfirmBulkDelete(false);
    exitSelect();
    for (const id of pickedGroups) dropThread(accountEmail, id);
    for (const id of pickedContacts) dropContact(accountEmail, id);
    if (pickedGroups.size) setGroups((prev) => prev.filter((g) => !pickedGroups.has(g.threadId)));
    if (pickedContacts.size) setContacts((prev) => prev.filter((c) => !pickedContacts.has(c.id)));
    const toastId = toastPending(
      entries.length > 1 ? t("delete.workingCount", { count: entries.length }) : t("delete.working"),
    );
    const results = await Promise.allSettled(
      entries.map(([id, kind]) => (kind === "group" ? api.deleteThread(id) : api.deleteContact(id))),
    );
    const failed = results.filter((r) => r.status !== "fulfilled").length;
    if (failed) {
      resolveToast(toastId, "error", t("delete.partialFailed"));
      // Bring the ones that didn't purge back into the list.
      try {
        await reload();
      } catch {
        /* the next sync reconciles */
      }
      return;
    }
    resolveToast(
      toastId,
      "success",
      entries.length > 1 ? t("delete.doneChats", { count: entries.length }) : t("delete.doneContact"),
    );
  }

  // Delete a whole contact (every 1:1 topic with them) — the dialog closes and the
  // row disappears right away; the purge runs behind a progress toast. A failure
  // restores it via reload.
  async function doDeleteContact(contact: ContactDTO) {
    setDeleteContactTarget(null);
    dropContact(accountEmail, contact.id);
    setContacts((prev) => prev.filter((c) => c.id !== contact.id));
    const toastId = toastPending(t("delete.working"));
    try {
      await api.deleteContact(contact.id);
      resolveToast(toastId, "success", t("delete.doneContact"));
    } catch (e) {
      resolveToast(toastId, "error", e instanceof Error ? e.message : t("delete.failed"));
      await reload();
    }
  }

  // Delete a whole group (it's a single thread) — same optimistic-then-purge.
  async function doDeleteGroup(group: GroupThreadDTO) {
    setDeleteGroupTarget(null);
    dropThread(accountEmail, group.threadId);
    setGroups((prev) => prev.filter((g) => g.threadId !== group.threadId));
    const toastId = toastPending(t("delete.working"));
    try {
      await api.deleteThread(group.threadId);
      resolveToast(toastId, "success", t("delete.doneGroup"));
    } catch (e) {
      resolveToast(toastId, "error", e instanceof Error ? e.message : t("delete.failed"));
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
        // AWAITED: the answer is "did a browser appear", not "did we ask".
        // See external-links.ts.
        if (await openExternal(res.url)) {
          setStatus(t("chats.unsubOpened"));
        } else {
          setStatusError(true);
          // NOT unsubFailed — no unsubscribe request was made. What failed is
          // opening the page the sender insists on.
          setStatus(t("chats.unsubOpenFailed"));
        }
      } else {
        setStatus(t("chats.unsubSent"));
      }
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.unsubFailed"));
    }
  }

  // Direction of each bulk toggle, read off the live selection. Each mirrors the
  // single-row logic: any unread → the toggle reads all; any in-Inbox → archives
  // all; any unmuted → mutes all.
  const anySelectedUnread =
    groups.some((g) => selectedIds.get(g.threadId) === "group" && g.unreadCount > 0) ||
    contacts.some((c) => selectedIds.get(c.id) === "contact" && c.unreadCount > 0);
  const anySelectedInInbox =
    groups.some((g) => selectedIds.get(g.threadId) === "group" && g.inInbox) ||
    contacts.some((c) => selectedIds.get(c.id) === "contact" && c.inInbox);
  const anySelectedUnmuted =
    groups.some((g) => selectedIds.get(g.threadId) === "group" && !g.muted) ||
    contacts.some((c) => selectedIds.get(c.id) === "contact" && !c.muted);

  return (
    <div className={`app-screen relative flex flex-col ${paneMode ? "pane-fill" : "mx-auto max-w-2xl"}`} style={{ background: "var(--chat-panel)" }}>
      {/* The three top rows (app bar · search · tabs) stay MOUNTED in every mode.
          Swapping them out for a selection bar re-flowed everything below and made
          the list jump, so multi-select only RE-DRESSES them: the app bar wears the
          bulk actions, the search box stays live (tapping it leaves selection and
          starts a plain search), and the tab row keeps its place but goes inert. */}
      <Header
        // The brand row is pinned LTR (logo start, account end); the selection
        // dressing is ordinary UI, so it follows the UI language like every other bar.
        forceLtr={!selectMode}
        // The ✕ is the one slot that can't reserve its space in both modes: it has no
        // resting twin, so a SwapSlot here would hold 36px of dead width in the brand
        // row. It doesn't need one — it's the same <SelectionAction> as the bulk
        // buttons opposite it, so it can never out-grow the row they already size.
        start={
          selectMode ? (
            <SelectionAction
              onClick={exitSelect}
              label={t("chat.cancelSelection")}
              icon={<X className="h-5 w-5" />}
            />
          ) : undefined
        }
        onTitleClick={
          selectMode
            ? undefined
            : () => {
                if (!syncing) runSync(t("chats.syncing"), { manual: true });
              }
        }
        title={
          <SwapSlot
            showAlt={selectMode}
            className="flex items-center"
            alt={
              <span className="text-sm tabular-nums">
                {t("chat.selectedCount", { count: selectedIds.size })}
              </span>
            }
          >
          {/* SHRINKS AND TRUNCATES rather than overflowing. At a large system
              font the wordmark is wider than the cell the header gives it, and
              without min-w-0 flexbox refuses to shrink it: the name was cut
              mid-glyph at the window edge ("ɔEmail"). An ellipsis reads as a
              deliberate abbreviation; a sliced letter reads as a broken app. */}
          <span
            dir="ltr"
            className="logo-tap inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden px-2 py-0.5"
            title={t("chats.sync")}
          >
            <span className={`truncate text-[1.125rem] font-bold tracking-tight${syncing ? " logo-sync" : ""}`}>
              {t("app.name")}
            </span>
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 transition-opacity ${syncing ? "animate-spin opacity-95" : "opacity-50"}`}
              style={{ color: "var(--accent)" }}
            />
          </span>
          </SwapSlot>
        }
        actions={
          <SwapSlot
            showAlt={selectMode}
            // Both dressings hug the row's end, so whichever one is narrower than the
            // reserved cell sits exactly where it sits today (logical `end` — it
            // follows the flip between the LTR brand row and the RTL selection row).
            className="flex min-w-0 items-center justify-end gap-1"
            alt={
              <ChatsSelectionActions
                count={selectedIds.size}
                anyUnread={anySelectedUnread}
                anyInInbox={anySelectedInInbox}
                anyUnmuted={anySelectedUnmuted}
                onMark={(read) => selectedIds.size > 0 && void bulkApply({ seen: read })}
                onMute={(mute) => selectedIds.size > 0 && void bulkApply({ muted: mute })}
                onArchive={(archived) => selectedIds.size > 0 && void bulkApply({ archived })}
                onDelete={() => selectedIds.size > 0 && setConfirmBulkDelete(true)}
              />
            }
          >
          <>
            {finePointer && (
              <>
                <button
                  ref={foldersBtnRef}
                  onClick={() => setFoldersMenuOpen((v) => !v)}
                  className="flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-black/5 active:bg-black/10"
                  aria-label={t("desktop.folders")}
                  title={t("desktop.folders")}
                >
                  <FolderClosed className="h-5 w-5" style={{ color: "var(--muted)" }} />
                </button>
                <ContextMenu
                  open={foldersMenuOpen}
                  onClose={() => setFoldersMenuOpen(false)}
                  anchorRef={foldersBtnRef}
                  items={[
                    { label: t("archive.title"), icon: <Archive className="h-4 w-4" />, onClick: () => setShowArchived(true) },
                    { label: t("folders.starred"), icon: <Star className="h-4 w-4" />, onClick: () => setShowStarred(true) },
                    { label: t("folders.spam"), icon: <MailX className="h-4 w-4" />, onClick: () => setShowSpam(true) },
                    { label: t("folders.trash"), icon: <Trash2 className="h-4 w-4" />, onClick: () => setShowTrash(true) },
                  ]}
                />
              </>
            )}
            <button
              onClick={() => setShowProfile(true)}
              className="ms-1 flex min-w-0 shrink items-center gap-2 rounded-full active:opacity-80"
              aria-label={t("profile.title")}
              title={t("profile.title")}
            >
              <span className="flex min-w-0 max-w-[42vw] flex-col leading-tight">
                <span className="truncate text-[0.8125rem] font-semibold">
                  {displayNameFor(displayName, accountEmail)}
                </span>
                <span
                  className="truncate text-[0.625rem]"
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
          </SwapSlot>
        }
      />

      {/* Search — never hidden by multi-select. Reaching for the box means the user
          is done picking rows and wants to look something up, so a tap drops the
          selection and hands them a plain search box (the effect below would clear
          it on the first keystroke anyway — this just makes the box usable at all). */}
      <div className="px-3 py-2" style={{ background: "var(--chat-header)" }}>
        <div
          className="flex items-center gap-2 rounded-full px-3"
          onPointerDown={() => {
            if (!selectMode) return;
            exitSelect();
            searchInputRef.current?.focus();
          }}
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          <input
            ref={searchInputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onFocus={() => selectMode && exitSelect()}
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

      {/* Tabs — the same mailbox, split into people / channels / bots. A modern
          segmented pill row: scrollbar hidden, active pill carries the accent
          fill + a soft lift, counts ride as inverted chips.
          While multi-selecting the row holds its place but goes disabled: a
          selection belongs to the bucket it was made in, so switching buckets
          mid-pick would silently throw it away. Matches the swipe/wheel/drag tab
          gestures, which already stand down during selection. */}
      <div
        ref={tabRowRef}
        className="no-scrollbar flex gap-1.5 overflow-x-auto px-2.5 pb-2 pt-0.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        {TABS.map((tabDef) => {
          const active = tab === tabDef.key;
          const count = counts[tabDef.key];
          return (
            <button
              key={tabDef.key}
              onClick={() => selectTab(tabDef.key)}
              disabled={selectMode}
              aria-pressed={active}
              className="flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[0.8125rem] font-medium transition-all duration-150 hover:bg-black/5 active:scale-95 disabled:pointer-events-none"
              style={{
                background: active ? "var(--accent)" : "transparent",
                color: active ? "#fff" : "var(--muted)",
                boxShadow: active
                  ? "0 1px 3px color-mix(in srgb, var(--accent) 45%, transparent)"
                  : undefined,
                opacity: selectMode ? 0.45 : undefined,
              }}
            >
              {t(tabDef.labelKey)}
              {count > 0 && (
                <span
                  className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[0.625rem] font-bold tabular-nums leading-none"
                  style={{
                    background: active
                      ? "rgba(255,255,255,0.24)"
                      : "color-mix(in srgb, var(--muted) 16%, transparent)",
                    color: active ? "#fff" : "var(--muted)",
                  }}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* The sync status (text/spinner/errors) used to live in a pinned pill
          here; it now rides on the unified pull-to-sync strip above the folder
          drawer (see below), so there's a single sync indicator instead of two. */}

      {/* List — drag sideways to move between tabs. The sync flourish overlays
          this box as a non-scrolling sibling, so the heap stays put while rows
          scroll underneath it. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        className="scroll-area swipe-grab flex-1 overflow-y-auto"
        onTouchStart={onSwipeStart}
        onTouchMove={onSwipeMove}
        onTouchEnd={onSwipeEnd}
        onTouchCancel={onSwipeEnd}
        onPointerDown={onMouseSwipeStart}
        onPointerMove={onMouseSwipeMove}
        onPointerUp={onMouseSwipeEnd}
        onPointerCancel={onMouseSwipeEnd}
        onClickCapture={onListClickCapture}
        onDragStart={(e) => {
          // While the mouse is held over the list, suppress the browser's native
          // link/image drag (the rows are <a>s) so it can't spawn a drag ghost that
          // fights the tab swipe. The list has no real drag-and-drop of its own.
          if (mouseDragRef.current) e.preventDefault();
        }}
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
                  <div className="text-[0.875rem] font-medium">
                    {t("chats.startChatWith", { email: searchEmail })}
                  </div>
                  <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
                    {searchEmail}
                  </div>
                </div>
              </button>
            )}

            {/* Pull-to-reveal stack — WhatsApp-style, hidden above the top and shown
                only by an overscroll pull (see usePullToReveal). FIRST detent: the
                folder drawer slides in. SECOND detent: pull past the open drawer and
                a sync spinner peeks from under the tabs; release armed → sync runs.
                Each clipping box's height IS the live pull distance. */}
            {!search.trim() && (
              <>
                {/* Unified sync strip — sits above the drawer, between the tabs and
                    the folder list. ONE indicator doing the job of the old pair:
                    the elastic pull-spinner (height tracks the live pull, the icon
                    rotates and fades in as you drag) AND the status text (label
                    while syncing, "added N"/"up-to-date" after, errors). It rests
                    open at SYNC_STRIP_H whenever a sync is in flight or a status is
                    showing; otherwise its height is the raw pull distance. */}
                {(() => {
                  // The breaker is backing off after repeated failures (incl. silent
                  // background polls) — show an honest, tappable "trouble updating"
                  // shelf so the user isn't left with a stale list and no signal.
                  const trouble = syncHealth.open && !syncing;
                  // A provider THROTTLE is the calm case (the app is fine, the provider
                  // is just slow) — amber + "showing saved mail", not red "trouble".
                  const throttled = trouble && syncHealth.throttled;
                  // A slow-but-successful round soft-paced the next sync — show the same
                  // calm amber "updating slowly · showing saved messages" reassurance so
                  // the gap reads as "working", not "stuck". Yields to any live status.
                  const slow = syncHealth.slow && !syncing && !status && !trouble;
                  // Calm amber covers both the throttle back-off and the soft slow pace.
                  const amber = throttled || slow;
                  // Open (rest at full height with text) while syncing, while a status
                  // note is up, while in trouble, or while soft-pacing; else it's the pull.
                  const syncOpen = pullSync || syncing || !!status || trouble || slow;
                  // A tinted shelf on an explicit sync error OR while backing off.
                  const showError = statusError || trouble;
                  // Prefer a live status note; otherwise the calm throttle line or the
                  // trouble + retry hint.
                  // While backing off, count down to the next auto-attempt so the user
                  // knows to wait rather than tapping retry to no effect; once the
                  // cooldown elapses, switch to the actionable "retry now" hint.
                  const retryIn =
                    trouble && !throttled
                      ? Math.ceil((syncHealth.retryAt - Date.now()) / 1000)
                      : 0;
                  const text =
                    status ??
                    (throttled || slow
                      ? t("chats.syncThrottled")
                      : trouble
                        ? retryIn > 0
                          ? `${t("chats.syncTrouble")} · ${t("chats.syncRetryIn", { n: retryIn })}`
                          : `${t("chats.syncTrouble")} · ${t("chats.tapToRetry")}`
                        : null);
                  const tappable = showError && !syncing;
                  return (
                    <div
                      className="flex shrink-0 items-center justify-center gap-2 overflow-hidden px-3 text-xs"
                      role={tappable ? "button" : undefined}
                      tabIndex={tappable ? 0 : undefined}
                      onClick={tappable ? manualRetry : undefined}
                      style={{
                        height: syncOpen ? SYNC_STRIP_H : drawerOver,
                        background: amber
                          ? "#fef3c7"
                          : showError
                            ? "#fee2e2"
                            : syncOpen
                              ? "var(--chat-header)"
                              : "var(--chat-bg)",
                        color: amber ? "#92400e" : showError ? "#b91c1c" : "var(--muted)",
                        cursor: tappable ? "pointer" : undefined,
                        transition: drawerSnapping ? "height 0.22s ease" : "none",
                      }}
                    >
                      {showError ? (
                        <AlertCircle className="h-4 w-4 shrink-0" />
                      ) : (
                        <Loader2
                          className={`h-5 w-5 shrink-0 ${syncOpen ? "animate-spin" : ""}`}
                          style={{
                            color: syncArmed || syncOpen ? "var(--accent)" : "var(--muted)",
                            opacity: syncOpen ? 1 : Math.min(1, drawerOver / 44),
                            transform: syncOpen ? "none" : `rotate(${drawerOver * 4}deg)`,
                          }}
                        />
                      )}
                      {syncOpen && text && <span className="truncate">{text}</span>}
                    </div>
                  );
                })()}
                {/* Folder drawer */}
                <div
                  style={{
                    height: drawerReveal,
                    overflow: "hidden",
                    flexShrink: 0,
                    transition: drawerSnapping ? "height 0.22s ease" : "none",
                  }}
                >
                  <FolderDrawer
                    archivedCount={archivedCount}
                    draftsCount={draftsSpace.length}
                    onDrafts={() => setDraftsSheetOpen(true)}
                    onArchive={() => setShowArchived(true)}
                    onStarred={() => setShowStarred(true)}
                    onSpam={() => setShowSpam(true)}
                    onTrash={() => setShowTrash(true)}
                  />
                </div>
              </>
            )}

            {/* Saved Messages — the chat with yourself. Always pinned here, just
                below the Archive area (which reveals above it on pull). */}
            {!search.trim() && (tab === "all" || tab === "person") && (
              <button
                onClick={openSavedMessages}
                disabled={openingSaved}
                className="flex w-full items-center gap-3 px-3 text-start active:bg-black/5 disabled:opacity-60"
                style={{
                  background: "var(--chat-panel)",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                <div
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
                  style={{ background: "var(--accent)", color: "#fff" }}
                >
                  <Bookmark className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 py-2.5 pe-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span className="min-w-0 truncate text-[0.9375rem] font-semibold" dir="auto">
                        {t("savedMessages.title")}
                      </span>
                      <Pin
                        className="h-3 w-3 shrink-0 self-center"
                        style={{ fill: "currentColor", color: "var(--muted)" }}
                      />
                    </span>
                    {selfContact?.lastMessageAt != null && (
                      <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                        {formatListStamp(selfContact.lastMessageAt)}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
                    {selfContact?.lastSnippet || t("savedMessages.subtitle")}
                  </div>
                </div>
              </button>
            )}

            {tab === "group"
              ? filteredGroups.length > 0 && (
                  <ul>
                    {filteredGroups.map((g) => (
                      <GroupThreadRow
                        key={g.threadId}
                        group={g}
                        active={g.contactId === activeContactId}
                        onMenu={() => setMenuGroup(g)}
                        selectionMode={selectMode}
                        selected={selectedIds.has(g.threadId)}
                        onToggle={() => toggleSelect(g.threadId, "group")}
                        onLongPress={() =>
                          search.trim()
                            ? setMenuGroup(g)
                            : selectMode
                              ? toggleSelect(g.threadId, "group")
                              : enterSelect(g.threadId, "group")
                        }
                      />
                    ))}
                  </ul>
                )
              : tab === "all" && !search.trim()
                ? allItems.length > 0 && (
                    <ul>
                      {allItems.map((item) =>
                        item.kind === "group" ? (
                          <GroupThreadRow
                            key={`g:${item.g.threadId}`}
                            group={item.g}
                            active={item.g.contactId === activeContactId}
                            onMenu={() => setMenuGroup(item.g)}
                            selectionMode={selectMode}
                            selected={selectedIds.has(item.g.threadId)}
                            onToggle={() => toggleSelect(item.g.threadId, "group")}
                            onLongPress={() =>
                              selectMode
                                ? toggleSelect(item.g.threadId, "group")
                                : enterSelect(item.g.threadId, "group")
                            }
                          />
                        ) : (
                          <ContactRow
                            key={`c:${item.c.id}`}
                            contact={item.c}
                            active={item.c.id === activeContactId}
                            onMenu={() => setMenuContact(item.c)}
                            selectionMode={selectMode}
                            selected={selectedIds.has(item.c.id)}
                            onToggle={() => toggleSelect(item.c.id)}
                            onLongPress={() =>
                              selectMode ? toggleSelect(item.c.id) : enterSelect(item.c.id)
                            }
                          />
                        ),
                      )}
                    </ul>
                  )
                : filtered.length > 0 && (
                  <>
                    {search.trim().length >= 1 && (
                      <SectionHeader>{t("chats.section.contacts")}</SectionHeader>
                    )}
                    <ul>
                      {filtered.map((c) => (
                        <ContactRow
                          key={c.id}
                          contact={c}
                          active={c.id === activeContactId}
                          onMenu={() => setMenuContact(c)}
                          selectionMode={selectMode}
                          selected={selectedIds.has(c.id)}
                          onToggle={() => toggleSelect(c.id)}
                          onLongPress={() =>
                            search.trim()
                              ? setMenuContact(c)
                              : selectMode
                                ? toggleSelect(c.id)
                                : enterSelect(c.id)
                          }
                        />
                      ))}
                    </ul>
                  </>
                )}

            {/* While searching off the Groups tab, also surface matching groups
                (by subject OR alias) so a renamed group is findable from any tab. */}
            {tab !== "group" && search.trim().length >= 1 && filteredGroups.length > 0 && (
              <>
                <SectionHeader>{t("chats.section.groups")}</SectionHeader>
                <ul>
                  {filteredGroups.map((g) => (
                    <GroupThreadRow
                      key={g.threadId}
                      group={g}
                      onMenu={() => setMenuGroup(g)}
                      selectionMode={false}
                      selected={false}
                      onToggle={() => {}}
                      onLongPress={() => setMenuGroup(g)}
                    />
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
                ) : msgSearchError ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                    <span>{t("common.loadFailed")}</span>
                    <button
                      onClick={() => setMsgRetry((k) => k + 1)}
                      className="rounded-lg px-3 py-1.5 text-sm font-medium"
                      style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
                    >
                      {t("common.retry")}
                    </button>
                  </div>
                ) : msgResults.length === 0 ? (
                  <p className="px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                    {t("chats.noMessagesMatch")}
                  </p>
                ) : (
                  <ul>
                    {msgResults.map((r) => (
                      <MessageResultRow key={r.messageId} result={r} alias={aliasFor(r.fromEmail)} />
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
                    <p className="mt-2 text-center text-[0.75rem]" style={{ color: "var(--muted)" }}>
                      {remoteNote}
                    </p>
                  )}
                  {remoteMore && !remoteSearching && (
                    <button
                      onClick={() => setConfirmSearchAll(true)}
                      className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl py-2 text-[0.75rem] font-medium"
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
              (tab === "group"
                ? filteredGroups.length > 0
                : tab === "all"
                  ? allItems.length > 0
                  : filtered.length > 0) && (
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

            {/* Boot load failed with nothing cached — a retry, not a fake "empty". */}
            {bootError && contacts.length === 0 && groups.length === 0 && !search ? (
              <CenterMsg
                grow
                icon={<AlertCircle className="h-10 w-10" />}
                text={
                  typeof navigator !== "undefined" && !navigator.onLine
                    ? t("offline.notSaved")
                    : t("common.loadFailed")
                }
                action={
                  <button
                    onClick={() => void retryBoot()}
                    className="mt-1 rounded-lg px-4 py-2 text-sm font-medium"
                    style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
                  >
                    {t("common.retry")}
                  </button>
                }
              />
            ) : (
              <>
                {/* Empty states */}
                {(tab === "group"
                  ? filteredGroups.length === 0
                  : tab === "all"
                    ? allItems.length === 0
                    : filtered.length === 0) &&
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
              </>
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
          onDelete={() => {
            setDeleteContactTarget(menuContact);
            setMenuContact(null);
          }}
        />
      )}

      {deleteContactTarget && (
        <ConfirmDialog
          title={t("delete.contactTitle")}
          body={t("delete.contactBody", {
            name: deleteContactTarget.customName || deleteContactTarget.name || deleteContactTarget.email,
          })}
          confirmLabel={t("delete.cta")}
          onConfirm={() => void doDeleteContact(deleteContactTarget)}
          onCancel={() => setDeleteContactTarget(null)}
        />
      )}

      {confirmBulkDelete &&
        (() => {
          // Group copy only when every selected row is a group; a mix (or contacts)
          // falls back to the generic "chats" wording, which reads fine for both.
          const allGroups =
            selectedIds.size > 0 && [...selectedIds.values()].every((k) => k === "group");
          return (
        <ConfirmDialog
          title={
            allGroups
              ? t("delete.groupsTitle", { count: selectedIds.size })
              : t("delete.contactsTitle", { count: selectedIds.size })
          }
          body={allGroups ? t("delete.groupsBody") : t("delete.contactsBody")}
          confirmLabel={t("delete.cta")}
          onConfirm={() => void bulkDelete()}
          onCancel={() => setConfirmBulkDelete(false)}
        />
          );
        })()}

      {renameContact && (
        <RenameSheet
          title={t("rename.contactTitle")}
          original={renameContact.name}
          current={renameContact.customName}
          onSave={(name) => applyState(renameContact.id, { customName: name })}
          onClose={() => setRenameContact(null)}
        />
      )}

      {menuGroup && (
        <GroupActionSheet
          group={menuGroup}
          onClose={() => setMenuGroup(null)}
          onApply={(patch) => applyGroupState(menuGroup.threadId, patch)}
          onRename={() => {
            setRenameGroup(menuGroup);
            setMenuGroup(null);
          }}
          onDelete={() => {
            setDeleteGroupTarget(menuGroup);
            setMenuGroup(null);
          }}
        />
      )}

      {deleteGroupTarget && (
        <ConfirmDialog
          title={t("delete.groupTitle")}
          body={t("delete.groupBody")}
          confirmLabel={t("delete.cta")}
          onConfirm={() => void doDeleteGroup(deleteGroupTarget)}
          onCancel={() => setDeleteGroupTarget(null)}
        />
      )}

      {confirmSearchAll && (
        <ConfirmDialog
          title={t("chats.searchServerAll")}
          body={t("chats.searchServerAllWarn")}
          confirmLabel={t("chats.searchServer")}
          onConfirm={() => {
            setConfirmSearchAll(false);
            void searchServer(true);
          }}
          onCancel={() => setConfirmSearchAll(false)}
        />
      )}

      {renameGroup && (
        <RenameSheet
          title={t("rename.groupTitle")}
          original={renameGroup.subject?.trim() || t("chats.groupChat")}
          current={renameGroup.customName}
          onSave={(name) => applyGroupState(renameGroup.threadId, { customName: name })}
          onClose={() => setRenameGroup(null)}
        />
      )}

      {showStarred && <StarredOverlay onClose={() => setShowStarred(false)} aliasFor={aliasFor} />}

      {/* Spam / Trash — a live, read-only view of the real server folder. */}
      {showSpam && (
        <FolderOverlay
          kind="spam"
          title={t("folders.spam")}
          icon={<MailX className="h-10 w-10" />}
          emptyText={t("folders.spamEmpty")}
          onClose={() => setShowSpam(false)}
        />
      )}
      {showTrash && (
        <FolderOverlay
          kind="trash"
          title={t("folders.trash")}
          icon={<Trash2 className="h-10 w-10" />}
          emptyText={t("folders.trashEmpty")}
          onClose={() => setShowTrash(false)}
        />
      )}

      {showProfile && (
        <ProfileSheet
          email={accountEmail}
          displayName={displayName}
          isAdmin={isAdmin}
          onClose={() => setShowProfile(false)}
        />
      )}

      {showArchived && (
        <ArchivedOverlay
          contacts={archivedContacts}
          groups={archivedGroups}
          onRestoreContact={(id) => applyState(id, { archived: false })}
          onRestoreGroup={(threadId) => applyGroupState(threadId, { archived: false })}
          onClose={() => setShowArchived(false)}
        />
      )}

      {/* Back to top — a small button that appears once the list is scrolled well
          down, snapping it back to the top in one tap. Sits opposite the compose
          FAB so they never overlap; hidden while multi-selecting. */}
      {!selectMode && showScrollTop && (
        <button
          onClick={() =>
            listRef.current?.scrollTo({ top: 0, behavior: "smooth" })
          }
          className="bubble-enter absolute bottom-5 z-30 flex h-11 w-11 items-center justify-center rounded-full shadow-lg active:scale-95"
          style={{
            insetInlineStart: 20,
            background: "var(--bubble-in)",
            color: "var(--fg)",
            border: "1px solid var(--border)",
            boxShadow: "0 3px 12px rgba(0,0,0,0.25)",
          }}
          aria-label={t("chats.scrollToTop")}
          title={t("chats.scrollToTop")}
        >
          <ArrowUp className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </button>
      )}

      {/* New conversation — compose FAB, its chat/group menu, and the overlay.
          Hidden while multi-selecting (the selection bar owns the screen then). */}
      {!selectMode && (
        <button
          onClick={() => setCompose((c) => (c ? null : "menu"))}
          className="absolute bottom-5 z-30 flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg active:scale-95"
          style={{ background: "var(--accent)", insetInlineEnd: 20, boxShadow: "0 4px 14px rgba(0,0,0,0.35)" }}
          aria-label={t("chats.newConversation")}
          title={t("chats.newConversation")}
        >
          <Pencil className="h-6 w-6" />
        </button>
      )}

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

      {/* The Drafts space + composing a new-conversation draft picked from it. */}
      {draftsSheetOpen && (
        <DraftsSheet
          drafts={draftsSpace}
          onClose={() => setDraftsSheetOpen(false)}
          onOpenReply={(contactId, threadId) => {
            setDraftsSheetOpen(false);
            router.push(`/chats/${contactId}/${threadId}`);
          }}
          onOpenNew={(d) => {
            setDraftsSheetOpen(false);
            setDraftCompose(d);
          }}
          onDelete={(d) => setConfirmDeleteDraft(d)}
        />
      )}
      {confirmDeleteDraft && (
        <ConfirmDialog
          title={t("chat.shelf.deleteTitle")}
          body={t("chat.shelf.deleteBody")}
          confirmLabel={t("chat.delete")}
          onConfirm={() => deleteSpaceDraft(confirmDeleteDraft)}
          onCancel={() => setConfirmDeleteDraft(null)}
        />
      )}
      {draftCompose && (
        <ComposeSheet
          to={draftCompose.to[0] ?? { address: "", name: null }}
          initialSubject={draftCompose.subject ?? undefined}
          initialBody={draftCompose.bodyText}
          draftToDelete={{ mailbox: draftCompose.mailbox, uid: draftCompose.uid }}
          recipientEditable
          onSaved={() => reloadDrafts(true)}
          onClose={() => setDraftCompose(null)}
        />
      )}
    </div>
  );
}

// The bulk actions the app bar wears while chats/groups are being multi-selected:
// mark read/unread, mute, archive, delete. Each toggle's direction is decided by
// the caller off the live selection. These are only the buttons — the surrounding
// chrome (✕ and the running count) is dressed onto the header itself, so the row
// never unmounts and the list below it never jumps. ThreadsScreen still swaps in a
// whole TopicSelectionBar; the icons and their order match so the two feel alike.
function ChatsSelectionActions({
  count,
  anyUnread,
  anyInInbox,
  anyUnmuted,
  onMark,
  onMute,
  onArchive,
  onDelete,
}: {
  count: number;
  anyUnread: boolean;
  anyInInbox: boolean;
  anyUnmuted: boolean;
  onMark: (read: boolean) => void;
  onMute: (mute: boolean) => void;
  onArchive: (archived: boolean) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const none = count === 0;
  return (
    <>
      <SelectionAction
        onClick={() => onMark(anyUnread)}
        disabled={none}
        label={anyUnread ? t("chats.menu.markRead") : t("chats.menu.markUnread")}
        icon={anyUnread ? <MailOpen className="h-5 w-5" /> : <Mail className="h-5 w-5" />}
      />
      <SelectionAction
        onClick={() => onMute(anyUnmuted)}
        disabled={none}
        label={anyUnmuted ? t("chats.menu.mute") : t("chats.menu.unmute")}
        icon={anyUnmuted ? <BellOff className="h-5 w-5" /> : <Bell className="h-5 w-5" />}
      />
      <SelectionAction
        onClick={() => onArchive(anyInInbox)}
        disabled={none}
        label={anyInInbox ? t("chats.menu.archive") : t("chats.menu.unarchive")}
        icon={anyInInbox ? <Archive className="h-5 w-5" /> : <ArchiveRestore className="h-5 w-5" />}
      />
      <SelectionAction
        onClick={onDelete}
        disabled={none}
        label={t("chat.delete")}
        icon={<Trash2 className="h-5 w-5" style={{ color: "#dc2626" }} />}
      />
    </>
  );
}

// The folder drawer revealed by pulling down the top of the chat list — quick
// access to the mail that lives OUTSIDE the Inbox: Drafts (unsent), Archive (real
// server move), Starred (flagged), Spam (Junk) and Trash (Deleted). A row of equal
// cells so it reads as one "shortcuts bar", not another tab system. Drafts lives
// here (a count badge signals when there are any) rather than as a pinned row.
function FolderDrawer({
  archivedCount,
  draftsCount,
  onDrafts,
  onArchive,
  onStarred,
  onSpam,
  onTrash,
}: {
  archivedCount: number;
  draftsCount: number;
  onDrafts: () => void;
  onArchive: () => void;
  onStarred: () => void;
  onSpam: () => void;
  onTrash: () => void;
}) {
  const t = useT();
  const cells: { key: string; icon: React.ReactNode; label: string; count?: number; onClick: () => void }[] = [
    { key: "drafts", icon: <Pencil className="h-5 w-5" />, label: t("drafts.spaceTitle"), count: draftsCount, onClick: onDrafts },
    { key: "archive", icon: <Archive className="h-5 w-5" />, label: t("archive.title"), count: archivedCount, onClick: onArchive },
    { key: "starred", icon: <Star className="h-5 w-5" />, label: t("folders.starred"), onClick: onStarred },
    { key: "spam", icon: <MailX className="h-5 w-5" />, label: t("folders.spam"), onClick: onSpam },
    { key: "trash", icon: <Trash2 className="h-5 w-5" />, label: t("folders.trash"), onClick: onTrash },
  ];
  return (
    <div
      className="flex items-stretch gap-1.5 px-2 py-2"
      style={{ height: DRAWER_H, background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}
    >
      {cells.map((c) => (
        <button
          key={c.key}
          onClick={c.onClick}
          className="flex flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 active:scale-95"
          style={{ background: "var(--chat-bg)" }}
        >
          <span className="relative flex items-center justify-center" style={{ color: "var(--muted)" }}>
            {c.icon}
            {c.count != null && c.count > 0 && (
              <span
                className="absolute -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[0.625rem] font-bold text-white"
                style={{ insetInlineEnd: -8, background: "var(--accent)" }}
              >
                {c.count}
              </span>
            )}
          </span>
          <span className="truncate text-[0.6875rem] font-medium leading-tight" style={{ color: "var(--fg)" }}>
            {c.label}
          </span>
        </button>
      ))}
    </div>
  );
}

// A live, read-only view of a real mail folder (Spam / Trash): fetched straight
// from the server on open — never threaded into the chat model. These aren't
// conversations, so rows are informational (sender · subject · date), not links.
function FolderOverlay({
  kind,
  title,
  icon,
  emptyText,
  onClose,
}: {
  kind: "spam" | "trash";
  title: string;
  icon: React.ReactNode;
  emptyText: string;
  onClose: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "error" }
    | { phase: "ready"; supported: boolean; messages: FolderMessageDTO[] }
  >({ phase: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  // The message open in the reader, the one pending a permanent-delete confirm,
  // and whether an action is in flight / just failed.
  const [reading, setReading] = useState<FolderMessageDTO | null>(null);
  const [confirmPurge, setConfirmPurge] = useState<FolderMessageDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(false);
  // Sender-type filter — the same people / channels / bots split as the inbox and
  // archive, applied to this flat folder. (No "group" — folder messages aren't
  // threaded into groups.)
  const [tab, setTab] = useState<"all" | "person" | "channel" | "bot">("all");

  useEffect(() => {
    let alive = true;
    setState({ phase: "loading" });
    api
      .folder(kind)
      .then((r) => alive && setState({ phase: "ready", supported: r.supported, messages: r.messages }))
      .catch(() => alive && setState({ phase: "error" }));
    return () => {
      alive = false;
    };
  }, [kind, reloadKey]);

  // Restore the message to the Inbox (un-junk / un-trash). The reader stays open
  // behind its spinner — it's one quick move and the user is still reading — and a
  // failure keeps it there with a note.
  async function act(msg: FolderMessageDTO, action: "inbox") {
    setBusy(true);
    setActionError(false);
    try {
      await api.folderAction(kind, msg.uid, action);
      setState((s) =>
        s.phase === "ready" ? { ...s, messages: s.messages.filter((m) => m.uid !== msg.uid) } : s,
      );
      setReading(null);
    } catch {
      setActionError(true);
    } finally {
      setBusy(false);
    }
  }

  // Delete: close the reader (and the confirm) at once, drop the row, and let a
  // progress toast carry the IMAP delete — the same non-blocking shape as every
  // other delete in the app. A failure re-reads the folder, restoring the row.
  function deleteMsg(msg: FolderMessageDTO) {
    setConfirmPurge(null);
    setReading(null);
    setActionError(false);
    setState((s) =>
      s.phase === "ready" ? { ...s, messages: s.messages.filter((m) => m.uid !== msg.uid) } : s,
    );
    const toastId = toastPending(t("delete.working"));
    void api
      .folderAction(kind, msg.uid, "delete")
      .then(() => resolveToast(toastId, "success", t("chat.deletedOne")))
      .catch(() => {
        resolveToast(toastId, "error", t("delete.failed"));
        setReloadKey((k) => k + 1);
      });
  }

  // The reader's delete button: Spam deletes straight to Trash (recoverable);
  // Trash asks to confirm the irreversible purge.
  function requestDelete(msg: FolderMessageDTO) {
    if (kind === "spam") deleteMsg(msg);
    else setConfirmPurge(msg);
  }

  // Tabs split the (already date-sorted) flat list by sender type without
  // reordering — "all" keeps the full list; each tab is a same-order subset. Tabs
  // only appear once at least two buckets have content (else "all" IS that bucket).
  const messages = state.phase === "ready" ? state.messages : [];
  const tabDefs = (
    [
      { key: "all", label: t("chats.tab.all"), count: messages.length },
      { key: "person", label: t("chats.tab.person"), count: messages.filter((m) => m.senderType === "person").length },
      { key: "channel", label: t("chats.tab.channel"), count: messages.filter((m) => m.senderType === "channel").length },
      { key: "bot", label: t("chats.tab.bot"), count: messages.filter((m) => m.senderType === "bot").length },
    ] as const
  ).filter((d) => d.key === "all" || d.count > 0);
  const showTabs =
    state.phase === "ready" && state.supported && messages.length > 0 && tabDefs.length >= 3;
  const activeTab = showTabs ? tab : "all";
  const visible = activeTab === "all" ? messages : messages.filter((m) => m.senderType === activeTab);

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
          aria-label={t("common.back")}
        >
          <ChevronRight className="h-6 w-6" />
        </button>
        <span className="font-semibold">{title}</span>
      </div>

      {showTabs && (
        <div
          className="flex gap-1 overflow-x-auto px-2 py-1.5"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          {tabDefs.map((d) => {
            const on = activeTab === d.key;
            return (
              <button
                key={d.key}
                onClick={() => setTab(d.key)}
                aria-pressed={on}
                className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[0.8125rem] font-medium"
                // Grey selected pill (not the inbox accent) → reads as "not inbox".
                style={{ background: on ? "var(--muted)" : "transparent", color: on ? "#fff" : "var(--muted)" }}
              >
                {d.label}
                <span className="text-[0.6875rem]" style={{ opacity: 0.85 }}>
                  {d.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="scroll-area flex-1 overflow-y-auto" style={{ background: "var(--chat-bg)" }}>
        {state.phase === "loading" ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : state.phase === "error" ? (
          <CenterMsg
            icon={<AlertCircle className="h-10 w-10" />}
            text={t("folders.loadError")}
            action={
              <button
                onClick={() => setReloadKey((k) => k + 1)}
                className="rounded-full px-4 py-1.5 text-sm font-medium"
                style={{ background: "var(--accent)", color: "#fff" }}
              >
                {t("common.retry")}
              </button>
            }
          />
        ) : !state.supported ? (
          <CenterMsg icon={icon} text={t("folders.unsupported")} />
        ) : state.messages.length === 0 ? (
          <CenterMsg icon={icon} text={emptyText} />
        ) : (
          <ul>
            {visible.map((m) => (
              <FolderMessageRow
                key={m.uid}
                msg={m}
                onSelect={() => {
                  setActionError(false);
                  setReading(m);
                }}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Reader — read the message, with the faithful IMAP actions in its footer. */}
      {reading && (
        <FolderReader
          msg={reading}
          kind={kind}
          busy={busy}
          actionError={actionError}
          onClose={() => !busy && setReading(null)}
          onMoveInbox={() => void act(reading, "inbox")}
          onDelete={() => requestDelete(reading)}
        />
      )}

      {confirmPurge && (
        <ConfirmDialog
          title={t("folders.purgeTitle")}
          body={t("folders.purgeBody")}
          confirmLabel={t("folders.deleteForever")}
          onConfirm={() => deleteMsg(confirmPurge)}
          onCancel={() => setConfirmPurge(null)}
        />
      )}
    </div>
  );
}

function FolderMessageRow({ msg, onSelect }: { msg: FolderMessageDTO; onSelect: () => void }) {
  const t = useT();
  const who = msg.fromName || msg.fromEmail || t("common.unknown");
  return (
    <li style={{ borderBottom: "1px solid var(--border)", background: "var(--chat-panel)" }}>
      <button
        onClick={onSelect}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-start active:bg-black/5"
      >
        <Avatar name={who} color="#4363d8" email={msg.fromEmail ?? undefined} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`truncate text-[0.875rem] ${msg.seen ? "font-medium" : "font-semibold"}`}
              dir="auto"
            >
              {who}
            </span>
            <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              {formatListStamp(msg.date)}
            </span>
          </div>
          <div className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
            {msg.subject?.trim() || t("common.noSubject")}
          </div>
        </div>
      </button>
    </li>
  );
}

// A read-only reader for one Spam/Trash message: fetches the full body live and
// renders the server-sanitized HTML (remote images held back) or the plain-text
// fallback, with the faithful actions (move to inbox / delete) in the footer.
function FolderReader({
  msg,
  kind,
  busy,
  actionError,
  onClose,
  onMoveInbox,
  onDelete,
}: {
  msg: FolderMessageDTO;
  kind: "spam" | "trash";
  busy: boolean;
  actionError: boolean;
  onClose: () => void;
  onMoveInbox: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [body, setBody] = useState<FolderMessageBodyDTO | null | "error">(null);

  useEffect(() => {
    let alive = true;
    setBody(null);
    api
      .folderMessage(kind, msg.uid)
      .then((r) => alive && setBody(r.message ?? "error"))
      .catch(() => alive && setBody("error"));
    return () => {
      alive = false;
    };
  }, [kind, msg.uid]);

  const who = msg.fromName || msg.fromEmail || t("common.unknown");

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
          aria-label={t("common.back")}
        >
          <ChevronRight className="h-6 w-6" />
        </button>
        <span className="min-w-0 flex-1 truncate font-semibold" dir="auto">
          {msg.subject?.trim() || t("common.noSubject")}
        </span>
      </div>

      <div className="scroll-area flex-1 overflow-y-auto" style={{ background: "var(--chat-bg)" }}>
        <div
          className="flex items-center gap-3 px-4 py-3"
          style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}
        >
          <Avatar name={who} color="#4363d8" email={msg.fromEmail ?? undefined} size={44} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.9375rem] font-semibold" dir="auto">
              {who}
            </div>
            {msg.fromEmail && (
              <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
                {msg.fromEmail}
              </div>
            )}
          </div>
          <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
            {formatListStamp(msg.date)}
          </span>
        </div>

        {body === null ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : body === "error" ? (
          <CenterMsg icon={<AlertCircle className="h-10 w-10" />} text={t("folders.loadError")} />
        ) : (
          <div className="px-3 py-3">
            {body.html ? (
              <HtmlBody
                html={body.html}
                loadSource={body.sourceHtml ? () => Promise.resolve(body.sourceHtml!) : undefined}
              />
            ) : body.text ? (
              <pre className="whitespace-pre-wrap break-words font-sans text-[0.9375rem] leading-relaxed" dir="auto">
                <LinkedText text={body.text} />
              </pre>
            ) : (
              <CenterMsg icon={<Mail className="h-10 w-10" />} text={t("folders.noBody")} />
            )}
          </div>
        )}
      </div>

      <div
        className="flex items-center gap-2 px-3 py-2.5"
        style={{ background: "var(--chat-header)", borderTop: "1px solid var(--border)" }}
      >
        <button
          onClick={onMoveInbox}
          disabled={busy}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-medium disabled:opacity-60"
          style={{ background: "var(--accent)", color: "#fff" }}
        >
          <Mail className="h-4 w-4" />
          {kind === "spam" ? t("folders.notSpam") : t("folders.moveToInbox")}
        </button>
        <button
          onClick={onDelete}
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium disabled:opacity-60"
          style={{ border: "1px solid var(--border)", color: "#ef4444" }}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
          {kind === "spam" ? t("folders.delete") : t("folders.deleteForever")}
        </button>
      </div>

      {actionError && (
        <div
          className="px-4 py-2 text-center text-[0.8125rem]"
          style={{ background: "var(--chat-header)", color: "#ef4444" }}
        >
          {t("folders.actionFailed")}
        </div>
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

// The Archived area — conversations moved out of the real Inbox (server-truth).
// A full-screen list; tap a row to open the chat, or "restore" to move it back to
// the Inbox (a real IMAP move, via the same archive toggle).
type ArchiveTab = "all" | "person" | "group" | "channel" | "bot";

function ArchivedOverlay({
  contacts,
  groups,
  onRestoreContact,
  onRestoreGroup,
  onClose,
}: {
  contacts: ContactDTO[];
  groups: GroupThreadDTO[];
  onRestoreContact: (contactId: string) => void;
  onRestoreGroup: (threadId: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [tab, setTab] = useState<ArchiveTab>("all");
  const empty = contacts.length === 0 && groups.length === 0;
  // Same buckets as the main list (people / groups / channels / bots), so the
  // archive reads identically — just split across tabs instead of one flat list.
  const people = contacts.filter((c) => c.senderType === "person");
  const channels = contacts.filter((c) => c.senderType === "channel");
  const bots = contacts.filter((c) => c.senderType === "bot");

  const contactRow = (c: ContactDTO) => (
    <ArchivedRow
      key={c.id}
      href={`/chats/${c.id}`}
      name={c.customName || c.name}
      sub={c.email}
      email={c.email}
      color={c.avatarColor}
      onRestore={() => onRestoreContact(c.id)}
      onClose={onClose}
      restoreLabel={t("archive.unarchive")}
    />
  );
  const groupRow = (g: GroupThreadDTO) => (
    <ArchivedRow
      key={g.threadId}
      href={`/chats/${g.contactId}/${g.threadId}?g=1`}
      name={g.customName || g.subject?.trim() || t("chats.groupChat")}
      sub={t("chats.participants", { count: g.participants.length + 1 })}
      group
      onRestore={() => onRestoreGroup(g.threadId)}
      onClose={onClose}
      restoreLabel={t("archive.unarchive")}
    />
  );

  // Tabs only earn their keep once more than one bucket has content (otherwise
  // "all" IS that bucket). They mirror the main list but desaturated — the
  // selected pill is grey, not the live-inbox accent, so it reads as "archive".
  const allTabDefs: { key: ArchiveTab; label: string; count: number }[] = [
    { key: "all", label: t("chats.tab.all"), count: contacts.length + groups.length },
    { key: "person", label: t("chats.tab.person"), count: people.length },
    { key: "group", label: t("chats.tab.group"), count: groups.length },
    { key: "channel", label: t("chats.tab.channel"), count: channels.length },
    { key: "bot", label: t("chats.tab.bot"), count: bots.length },
  ];
  const tabDefs = allTabDefs.filter((d) => d.key === "all" || d.count > 0);
  const bucketCount = [people, groups, channels, bots].filter((b) => b.length > 0).length;
  const showTabs = bucketCount >= 2;
  const active = tabDefs.some((d) => d.key === tab) ? tab : "all";

  // "all" is a unified, recency-sorted view of everything; the rest filter.
  const allRows = [
    ...contacts.map((c) => ({ date: c.lastMessageAt ?? 0, node: contactRow(c) })),
    ...groups.map((g) => ({ date: g.lastMessageAt ?? 0, node: groupRow(g) })),
  ]
    .sort((a, b) => b.date - a.date)
    .map((x) => x.node);
  const rows =
    !showTabs || active === "all"
      ? allRows
      : active === "group"
        ? groups.map(groupRow)
        : active === "channel"
          ? channels.map(contactRow)
          : active === "bot"
            ? bots.map(contactRow)
            : people.map(contactRow);

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
          aria-label={t("common.back")}
        >
          <ChevronRight className="h-6 w-6" />
        </button>
        <span className="font-semibold">{t("archive.title")}</span>
      </div>

      {!empty && showTabs && (
        <div
          className="flex gap-1 overflow-x-auto px-2 py-1.5"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          {tabDefs.map((d) => {
            const on = active === d.key;
            return (
              <button
                key={d.key}
                onClick={() => setTab(d.key)}
                aria-pressed={on}
                className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[0.8125rem] font-medium"
                // Grey selected pill (not the inbox accent) → the "archive" feel.
                style={{ background: on ? "var(--muted)" : "transparent", color: on ? "#fff" : "var(--muted)" }}
              >
                {d.label}
                <span className="text-[0.6875rem]" style={{ opacity: 0.85 }}>
                  {d.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="scroll-area flex-1 overflow-y-auto" style={{ background: "var(--chat-bg)" }}>
        {empty ? (
          <div
            className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
            style={{ color: "var(--muted)" }}
          >
            <Archive className="h-10 w-10" />
            <p className="text-sm">{t("archive.empty")}</p>
          </div>
        ) : (
          <ul>{rows}</ul>
        )}
      </div>
    </div>
  );
}

function ArchivedRow({
  href,
  name,
  sub,
  email,
  color,
  group,
  onRestore,
  onClose,
  restoreLabel,
}: {
  href: string;
  name: string;
  sub: string;
  email?: string;
  color?: string;
  group?: boolean;
  onRestore: () => void;
  onClose: () => void;
  restoreLabel: string;
}) {
  return (
    <li
      className="flex items-center gap-3 px-3 py-2.5"
      style={{ background: "var(--chat-panel)", borderBottom: "1px solid var(--border)" }}
    >
      <Link href={href} onClick={onClose} className="flex min-w-0 flex-1 items-center gap-3">
        {group ? (
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
            style={{ background: "var(--accent)" }}
          >
            <Users className="h-5 w-5" />
          </div>
        ) : (
          <Avatar name={name} color={color ?? "#4363d8"} email={email} size={44} />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.9375rem] font-semibold" dir="auto">
            {name}
          </div>
          <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir={group ? "auto" : "ltr"}>
            {sub}
          </div>
        </div>
      </Link>
      <button
        onClick={onRestore}
        className="flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[0.75rem] font-medium"
        style={{ color: "var(--accent)", border: "1px solid var(--border)" }}
      >
        <ArchiveRestore className="h-3.5 w-3.5" />
        {restoreLabel}
      </button>
    </li>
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

function MessageResultRow({
  result,
  alias,
}: {
  result: SearchResultDTO;
  // The custom alias for this message's sender (if it's a renamed contact), so a
  // search hit shows the same name as everywhere else. The real From name/address
  // is still revealed via the tooltip.
  alias?: string | null;
}) {
  const t = useT();
  const isOut = result.direction === "out";
  const who = isOut ? t("common.you2") : alias || result.fromName || result.fromEmail || "";
  return (
    <li>
      <Link
        href={`/chats/${result.contactId}/${result.threadId}?m=${encodeURIComponent(result.messageId)}`}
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
            <span className="truncate text-[0.875rem] font-semibold" dir="auto">
              {result.subject?.trim() || t("common.noSubject")}
            </span>
            <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              {formatListStamp(result.date)}
            </span>
          </div>
          <div className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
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

function ContactRow({
  contact,
  active = false,
  onMenu,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
}: {
  contact: ContactDTO;
  // Desktop: this contact's chat is open in the adjacent pane → highlight the row.
  active?: boolean;
  onMenu: () => void;
  selectionMode: boolean;
  selected: boolean;
  onToggle: () => void;
  onLongPress: () => void;
}) {
  const t = useT();
  // The user's alias wins the headline; the real name stays beside it (small,
  // muted, in parentheses) so the default identity is never lost.
  const shown = contact.customName || contact.name;
  // Long-press (or right-click) arms multi-select; the trailing ⋮ button still
  // opens the single-chat actions sheet. In selection mode a tap toggles this row
  // (capture phase) instead of navigating — the same gesture as the topic list.
  const press = useLongPress(onLongPress, { onTap: selectionMode ? onToggle : undefined });
  return (
    <li
      className={`flex select-none items-stretch [-webkit-touch-callout:none]${active && !selectionMode ? " nav-active" : ""}`}
      style={{
        borderBottom: "1px solid var(--border)",
        background: selectionMode && selected ? "var(--chat-header)" : undefined,
      }}
      aria-current={active ? "true" : undefined}
      aria-pressed={selectionMode ? selected : undefined}
      {...press}
    >
      {selectionMode && (
        <span className="flex shrink-0 items-center ps-3">
          <span
            className="flex h-6 w-6 items-center justify-center rounded-full"
            style={{
              background: selected ? "var(--accent)" : "transparent",
              border: selected ? "none" : "2px solid var(--border)",
              color: "#fff",
            }}
            aria-hidden
          >
            {selected && <Check className="h-4 w-4" />}
          </span>
        </span>
      )}
      <Link
        href={`/chats/${contact.id}`}
        className="row-hover flex min-w-0 flex-1 items-center gap-3 py-2.5 px-3 active:bg-black/5"
      >
        <Avatar name={shown} color={contact.avatarColor} email={contact.email} />
        <div className="min-w-0 flex-1">
          {/* Headline: the alias (or real name), the real name kept beside an
              alias, and the last-message stamp. */}
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-baseline gap-1.5">
              {contact.senderType === "channel" && (
                <Megaphone className="h-3.5 w-3.5 shrink-0 self-center" style={{ color: "var(--muted)" }} />
              )}
              {contact.senderType === "bot" && (
                <Bot className="h-3.5 w-3.5 shrink-0 self-center" style={{ color: "var(--muted)" }} />
              )}
              <span className="min-w-0 truncate text-[0.9375rem] font-semibold" dir="auto">{shown}</span>
              {contact.customName && (
                <span
                  className="min-w-0 shrink truncate text-[0.75rem]"
                  style={{ color: "var(--muted)" }}
                  dir="auto"
                >
                  ({contact.name})
                </span>
              )}
            </span>
            <span
              className="flex shrink-0 items-center gap-1 text-[0.6875rem]"
              style={{ color: "var(--muted)" }}
            >
              {contact.pinned && <Pin className="h-3 w-3" style={{ fill: "currentColor" }} />}
              {formatListStamp(contact.lastMessageAt)}
            </span>
          </div>
          {/* The address is always shown; the topic count sits opposite it. */}
          <div className="flex items-center justify-between gap-2">
            <span
              className="min-w-0 truncate text-[0.75rem]"
              style={{ color: "var(--muted)" }}
              dir="ltr"
            >
              {contact.email}
            </span>
            {contact.threadCount > 0 && (
              <span
                className="flex shrink-0 items-center gap-0.5 text-[0.6875rem] tabular-nums"
                style={{ color: "var(--muted)" }}
                title={t("chats.topicCount", { count: contact.threadCount })}
              >
                <MessagesSquare className="h-3 w-3" />
                {contact.threadCount}
              </span>
            )}
          </div>
          {/* Last-message preview + unread badge. */}
          <div className="flex items-center justify-between gap-2">
            <span
              className="flex min-w-0 items-center gap-1 text-[0.8125rem]"
              style={{ color: "var(--muted)" }}
              dir="auto"
            >
              {contact.muted && <BellOff className="h-3 w-3 shrink-0" />}
              <span className="truncate">
                {contact.draftPreview ? (
                  <>
                    <span style={{ color: "var(--accent)" }}>{t("chats.draftLabel")}: </span>
                    {contact.draftPreview}
                  </>
                ) : (
                  contact.lastSnippet
                )}
              </span>
            </span>
            <LinkPending />
            <UnreadBadge count={contact.unreadCount} muted={contact.muted} />
          </div>
        </div>
      </Link>
      {!selectionMode && (
        <button
          onClick={onMenu}
          className="flex w-10 shrink-0 items-center justify-center active:bg-black/10"
          style={{ color: "var(--muted)" }}
          aria-label={t("chats.chatActions")}
        >
          <MoreVertical className="h-5 w-5" />
        </button>
      )}
    </li>
  );
}

// A group conversation row in the Groups tab — its subject is the group's name,
// with a roster of participants, opening straight into the chat.
function GroupThreadRow({
  group,
  active = false,
  onMenu,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
}: {
  group: GroupThreadDTO;
  // Desktop: this group's chat is open in the adjacent pane → highlight the row.
  active?: boolean;
  onMenu: () => void;
  selectionMode: boolean;
  selected: boolean;
  onToggle: () => void;
  onLongPress: () => void;
}) {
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
  // Long-press / right-click arms multi-select; the ⋮ still opens the group sheet.
  const press = useLongPress(onLongPress, { onTap: selectionMode ? onToggle : undefined });
  return (
    <li
      className={`flex select-none items-stretch [-webkit-touch-callout:none]${active && !selectionMode ? " nav-active" : ""}`}
      style={{
        borderBottom: "1px solid var(--border)",
        background: selectionMode && selected ? "var(--chat-header)" : undefined,
      }}
      aria-current={active ? "true" : undefined}
      aria-pressed={selectionMode ? selected : undefined}
      {...press}
    >
      {selectionMode && (
        <span className="flex shrink-0 items-center ps-3">
          <span
            className="flex h-6 w-6 items-center justify-center rounded-full"
            style={{
              background: selected ? "var(--accent)" : "transparent",
              border: selected ? "none" : "2px solid var(--border)",
              color: "#fff",
            }}
            aria-hidden
          >
            {selected && <Check className="h-4 w-4" />}
          </span>
        </span>
      )}
      <Link
        href={`/chats/${group.contactId}/${group.threadId}?g=1`}
        className="row-hover flex min-w-0 flex-1 items-center gap-3 py-2.5 px-3 active:bg-black/5"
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
              <span className="min-w-0 truncate text-[0.9375rem] font-semibold" dir="auto">
                {shown}
              </span>
              {group.customName && (
                <span
                  className="min-w-0 shrink truncate text-[0.75rem]"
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
                className="flex items-center gap-0.5 text-[0.6875rem] tabular-nums"
                title={t("chats.participants", { count: group.participants.length + 1 })}
              >
                <Users className="h-3 w-3" />
                {group.participants.length + 1}
              </span>
              <span className="text-[0.6875rem]">{formatListStamp(group.lastMessageAt)}</span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[0.8125rem]" style={{ color: "var(--muted)" }} dir="auto">
              {group.draftPreview ? (
                <>
                  <span style={{ color: "var(--accent)" }}>{t("chats.draftLabel")}: </span>
                  {group.draftPreview}
                </>
              ) : (
                group.snippet || roster || t("chats.participants", { count: group.participants.length + 1 })
              )}
            </span>
            <LinkPending />
            <UnreadBadge count={group.unreadCount} muted={group.muted} />
          </div>
        </div>
      </Link>
      {!selectionMode && (
        <button
          onClick={onMenu}
          className="flex w-10 shrink-0 items-center justify-center active:bg-black/10"
          style={{ color: "var(--muted)" }}
          aria-label={t("chats.chatActions")}
        >
          <MoreVertical className="h-5 w-5" />
        </button>
      )}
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
  onDelete,
}: {
  contact: ContactDTO;
  onClose: () => void;
  onApply: (patch: {
    pinned?: boolean;
    muted?: boolean;
    archived?: boolean;
    seen?: boolean;
    snoozedUntil?: number | null;
  }) => void;
  onUnsubscribe: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  const [mode, setMode] = useState<"main" | "snooze">("main");
  // Back mirrors the sheet's own affordance: from the snooze sub-menu it steps
  // back to the main list (like its "back" row); from the main list it closes.
  useBackClose(() => {
    if (mode === "snooze") {
      setMode("main"); // step back to the main list, stay open
      return "keep";
    }
    onClose();
  });
  const snoozed = contact.snoozedUntil != null && contact.snoozedUntil > Date.now();
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={onClose}>
      <div className="m-backdrop absolute inset-0 bg-black/40" />
      <div
        className="m-sheet relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-2"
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
              icon={
                contact.unreadCount > 0 ? (
                  <MailOpen className="h-5 w-5" />
                ) : (
                  <Mail className="h-5 w-5" />
                )
              }
              label={
                contact.unreadCount > 0
                  ? t("chats.menu.markRead")
                  : t("chats.menu.markUnread")
              }
              onClick={() => onApply({ seen: contact.unreadCount > 0 })}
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
                contact.inInbox ? (
                  <Archive className="h-5 w-5" />
                ) : (
                  <ArchiveRestore className="h-5 w-5" />
                )
              }
              label={contact.inInbox ? t("chats.menu.archive") : t("chats.menu.unarchive")}
              // Archived = out of the Inbox; archiving sends archived:true (a real
              // IMAP move out), restoring sends archived:false (move back in).
              onClick={() => onApply({ archived: contact.inInbox })}
            />
            {contact.canUnsubscribe && (
              <SheetItem
                icon={<MailX className="h-5 w-5" />}
                label={t("chats.menu.unsubscribe")}
                onClick={onUnsubscribe}
              />
            )}
            <SheetItem
              icon={<Trash2 className="h-5 w-5" />}
              label={t("chats.menu.deleteContact")}
              onClick={onDelete}
              danger
            />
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

// The actions sheet for a group conversation — the group counterpart to
// ActionSheet. Groups carry only the local 🟡 layer (mute / archive / alias via
// threadState), so this is a leaner list: rename, mute, archive. No pin, snooze,
// or unsubscribe, and nothing here is ever signalled to the group.
function GroupActionSheet({
  group,
  onClose,
  onApply,
  onRename,
  onDelete,
}: {
  group: GroupThreadDTO;
  onClose: () => void;
  onApply: (patch: { muted?: boolean; archived?: boolean; seen?: boolean }) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  const subject = group.subject?.trim() || t("chats.groupChat");
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={onClose}>
      <div className="m-backdrop absolute inset-0 bg-black/40" />
      <div
        className="m-sheet relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-2"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2 px-4 pb-1 pt-3 text-sm font-semibold"
          dir="auto"
        >
          <Users className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          <span className="truncate">{group.customName || subject}</span>
        </div>
        <ul>
          <SheetItem
            icon={<Pencil className="h-5 w-5" />}
            label={t("rename.contactAction")}
            onClick={onRename}
          />
          <SheetItem
            icon={
              group.unreadCount > 0 ? (
                <MailOpen className="h-5 w-5" />
              ) : (
                <Mail className="h-5 w-5" />
              )
            }
            label={
              group.unreadCount > 0
                ? t("chats.menu.markRead")
                : t("chats.menu.markUnread")
            }
            onClick={() => onApply({ seen: group.unreadCount > 0 })}
          />
          <SheetItem
            icon={<BellOff className="h-5 w-5" />}
            label={group.muted ? t("chats.menu.unmute") : t("chats.menu.mute")}
            onClick={() => onApply({ muted: !group.muted })}
          />
          <SheetItem
            icon={
              group.inInbox ? (
                <Archive className="h-5 w-5" />
              ) : (
                <ArchiveRestore className="h-5 w-5" />
              )
            }
            label={group.inInbox ? t("chats.menu.archive") : t("chats.menu.unarchive")}
            onClick={() => onApply({ archived: group.inInbox })}
          />
          <SheetItem
            icon={<Trash2 className="h-5 w-5" />}
            label={t("chats.menu.deleteGroup")}
            onClick={onDelete}
            danger
          />
        </ul>
      </div>
    </div>
  );
}

function SheetItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <li>
      <button
        onClick={onClick}
        className="flex w-full items-center gap-3 px-4 py-3 text-[0.9375rem] active:bg-black/5"
        style={danger ? { color: "#dc2626" } : undefined}
      >
        <span style={{ color: danger ? "#dc2626" : "var(--muted)" }}>{icon}</span>
        {label}
      </button>
    </li>
  );
}

// Every starred (\Flagged) message in one place — the "starred messages" collection.
function StarredOverlay({
  onClose,
  aliasFor,
}: {
  onClose: () => void;
  aliasFor: (email: string | null | undefined) => string | null;
}) {
  const t = useT();
  const [starred, setStarred] = useState<SearchResultDTO[] | null>(null);
  useOnEscape(onClose);
  useBackClose(onClose);
  useEffect(() => {
    let alive = true;
    api
      .starred()
      .then((r) => alive && setStarred(r.starred))
      .catch(() => alive && setStarred([]));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("profile.starredMessages")}</span>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto">
        {starred === null ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : starred.length === 0 ? (
          <CenterMsg
            icon={<Star className="h-10 w-10" />}
            text={t("chats.starredEmpty")}
          />
        ) : (
          <ul>
            {starred.map((r) => (
              <MessageResultRow key={r.messageId} result={r} alias={aliasFor(r.fromEmail)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CenterMsg({
  icon,
  text,
  grow,
  action,
}: {
  icon: React.ReactNode;
  text: string;
  grow?: boolean;
  action?: React.ReactNode;
}) {
  return (
    <div
      className={`flex ${grow ? "flex-1" : "h-full"} flex-col items-center justify-center gap-3 px-6 text-center`}
      style={{ color: "var(--muted)" }}
    >
      {icon}
      <p className="text-sm">{text}</p>
      {action}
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
  const finePointer = useHasFinePointer();
  const [recipients, setRecipients] = useState<{ address: string; name: string | null }[]>(
    initialEmail ? [{ address: initialEmail.toLowerCase(), name: null }] : [],
  );
  const [input, setInput] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  // The same message, formatted. Null until the expanded composer has been
  // used: a plain first line stays a plain-text mail, and only what the person
  // actually styled brings an HTML part with it.
  const [bodyHtml, setBodyHtml] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const attach = useAttachments();
  const [showSubject, setShowSubject] = useState(false);
  const [sending, setSending] = useState(false);
  // Synchronous double-submit guard: the `sending` STATE updates async, so a fast
  // double-Enter can pass the disabled check twice and open two conversations.
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useOnEscape(onClose);

  // The 1:1 "new chat" view is a full-screen fixed overlay with a composer at the
  // bottom. Pin it to the visual viewport so opening the keyboard doesn't pan the
  // whole thing (and its background) upward — only the composer rides the keyboard.
  const directOverlayRef = useRef<HTMLDivElement>(null);
  const directView = mode === "direct" && recipients.length === 1;
  // Live "soft keyboard is up" flag for the send-key policy below — same signal
  // the chat composer keeps (see keyboardOpenRef there for why the DOM can't
  // be trusted for this).
  const keyboardOpenRef = useRef(false);
  useKeyboardViewport(directOverlayRef, directView, (open) => {
    keyboardOpenRef.current = open;
  });

  // Back mirrors the header affordance: from the 1:1 chat view it steps back to
  // the recipient picker (like the view's ‹ arrow); otherwise it closes compose.
  useBackClose(() => {
    if (directView) {
      setRecipients([]);
      setError(null);
      setShowSubject(false);
      return "keep"; // step back to the picker, stay open
    }
    onClose();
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
          contactMatchesQuery(c, q),
      )
      .slice(0, 6);
  }, [input, contacts, recipients, selfLc]);

  // Messenger-style picker for a 1:1 chat — your whole address book (filtered by
  // what's typed), tap to open the chat. Plus a "start with this email" row when
  // a brand-new address is typed.
  const pickList = useMemo(() => {
    const q = input.trim().toLowerCase();
    return contacts
      .filter((c) => c.email.toLowerCase() !== selfLc && contactMatchesQuery(c, q))
      .slice(0, 60);
  }, [contacts, input, selfLc]);
  const typedEmail = EMAIL_RE.test(input.trim().toLowerCase()) ? input.trim().toLowerCase() : null;

  function addRecipient(address: string, name: string | null) {
    const a = address.trim().toLowerCase();
    if (!a) return;
    if (a === selfLc) {
      // Your own address → that's Saved Messages, the chat with yourself. Open it
      // (creating it on first use) instead of treating you as a recipient.
      void api
        .savedMessages()
        .then(({ contactId }) => router.push(`/chats/${contactId}`))
        .catch(() => setError(t("chats.errSendFailed")));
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
    if (sendingRef.current) return; // a send is already in flight
    // Fold any half-typed recipient into the list before sending.
    let recips = recipients;
    const typed = input.trim().toLowerCase();
    if (typed) {
      if (EMAIL_RE.test(typed)) {
        // Self is allowed: a self-only send is filed as Saved Messages by the server.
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
    if (!body.trim() && !attach.files.length) {
      setError(t("chats.errEmptyBody"));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(null);
    // No signature is appended here any more: it is added by hand, from the
    // expanded composer's own button, and only where the person asked for it.
    const finalBody = body.trim();
    const composedStyle = {
      fontFamily: fontFamilyFor(prefs.composeFont),
      fontSizePx: prefs.composeSize,
      color: prefs.composeColor,
    };
    try {
      const res = await api.compose({
        to: recips.map((r) => ({ address: r.address, name: r.name })),
        subject: subject.trim(),
        body: finalBody,
        bodyHtml: bodyHtml
          ? composedBodyHtml(bodyHtml, composedStyle)
          : composedBodyHtml(textToHtml(finalBody), composedStyle),
        files: attach.files.length ? attach.files : undefined,
      });
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("chats.errSendFailed"));
      setSending(false);
      sendingRef.current = false; // allow a retry after a failure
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
            <div className="truncate text-[0.9375rem] font-semibold" dir="auto">
              {r.name || r.address}
            </div>
            <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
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
            className="px-3 py-1.5 text-start text-[0.75rem] font-medium"
            style={{ color: "var(--accent)" }}
          >
            + {t("chats.addSubject")}
          </button>
        )}

        <div className="px-2" style={{ background: "var(--chat-header)" }}>
          <AttachInput inputRef={attach.inputRef} onPick={attach.pick} />
          <AttachStrip files={attach.files} onRemove={attach.remove} />
        </div>
        {/* The expanded surface takes the row's place here exactly as it does
            in a conversation — same component, same rules — so the first
            message of a chat can be written with the same tools as the
            hundredth. */}
        {expanded ? (
          <ExpandedComposer
            initialHtml={bodyHtml ?? textToHtml(body)}
            onSync={(html) => {
              setBodyHtml(html);
              setBody(htmlToText(html));
            }}
            buildPreview={(html) =>
              composedBodyHtml(html, {
                fontFamily: fontFamilyFor(prefs.composeFont),
                fontSizePx: prefs.composeSize,
                color: prefs.composeColor,
              })
            }
            onClose={() => setExpanded(false)}
            onAttach={attach.open}
            onSend={() => {
              setExpanded(false);
              void submit();
            }}
          />
        ) : (
        <div className="flex items-end gap-2 px-2 py-2" style={{ background: "var(--chat-header)" }}>
          <button
            type="button"
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setExpanded(true)}
            className="mb-2 shrink-0"
            aria-label={t("chat.expanded.open")}
            title={t("chat.expanded.open")}
          >
            <Type className="h-5 w-5" style={{ color: "var(--muted)" }} />
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={attach.open}
            className="mb-2 shrink-0"
            aria-label={t("chat.attachFile")}
            title={t("chat.attachFile")}
          >
            <Paperclip className="h-5 w-5" style={{ color: "var(--muted)" }} />
          </button>
          <textarea
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              // Typed plain text replaces whatever was styled before: the
              // field the person is looking at is the message.
              setBodyHtml(null);
            }}
            onKeyDown={(e) => {
              // The shared send-key policy — identical to the chat composer's
              // (Ctrl+Enter hatch, desktop-only Enter-to-send, IME-safe), so
              // the two composers can't drift apart again.
              handleComposerSendKey(e, {
                finePointer,
                enterToSend: prefs.enterToSend,
                keyboardOpen: keyboardOpenRef.current,
                send: () => void submit(),
              });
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
        )}
      </div>
    );
  }

  return (
    <div className="m-screen fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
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
            <span className="text-[0.8125rem] font-medium" style={{ color: "var(--muted)" }}>
              {t("chats.to")}
            </span>
            {recipients.map((r) => (
              <span
                key={r.address}
                className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[0.8125rem]"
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
            <div className="mt-1.5 flex items-center gap-1 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
              <Users className="h-3.5 w-3.5 shrink-0" />
              {t("chats.groupRecipientsHint", { count: recipients.length })}
            </div>
          )}
          {isDirect && recipients.length === 0 && (
            <div className="mt-1.5 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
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
                <span className="truncate text-[0.8125rem] font-medium" dir="ltr">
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
                      <div className="truncate text-[0.875rem] font-medium" dir="auto">
                        {c.name}
                      </div>
                      <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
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
                        <div className="truncate text-[0.875rem] font-medium" dir="auto">
                          {c.name}
                        </div>
                        <div className="truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="ltr">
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

            {/* Body — plain, with the expanded surface one tap away. */}
            {expanded ? (
              <ExpandedComposer
                initialHtml={bodyHtml ?? textToHtml(body)}
                onSync={(html) => {
                  setBodyHtml(html);
                  setBody(htmlToText(html));
                }}
                buildPreview={(html) =>
                  composedBodyHtml(html, {
                    fontFamily: fontFamilyFor(prefs.composeFont),
                    fontSizePx: prefs.composeSize,
                    color: prefs.composeColor,
                  })
                }
                onClose={() => setExpanded(false)}
                onAttach={attach.open}
              />
            ) : (
              <div className="relative">
                <textarea
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setBodyHtml(null);
                  }}
                  placeholder={t("chats.bodyPlaceholder")}
                  dir="auto"
                  className="min-h-[180px] w-full resize-none bg-transparent px-3 py-3 pb-10 text-sm outline-none"
                />
                <button
                  type="button"
                  onClick={attach.open}
                  aria-label={t("chat.attachFile")}
                  title={t("chat.attachFile")}
                  className="absolute bottom-2 end-12 flex h-8 w-8 items-center justify-center rounded-lg"
                  style={{ color: "var(--muted)" }}
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  aria-label={t("chat.expanded.open")}
                  title={t("chat.expanded.open")}
                  className="absolute bottom-2 end-3 flex h-8 w-8 items-center justify-center rounded-lg"
                  style={{ color: "var(--muted)" }}
                >
                  <Type className="h-4 w-4" />
                </button>
              </div>
            )}
            <div className="px-3">
              <AttachInput inputRef={attach.inputRef} onPick={attach.pick} />
              <AttachStrip files={attach.files} onRemove={attach.remove} />
            </div>
          </>
        )}

        {(error || attach.error) && (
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
