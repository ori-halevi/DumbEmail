"use client";

import { consumeOpenedByNotification } from "@/lib/client/native-notification-route";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { useAccount } from "@/components/screens/AccountContext";
import {
  Loader2,
  Send,
  X,
  Paperclip,
  TextQuote,
  Type,
  Image as ImageIcon,
  Camera,
  FolderOpen,
  CornerUpLeft,
  CornerUpRight,
  RefreshCw,
  Users,
  File as FileIcon,
  Download,
  Play,
  Pause,
  Info,
  Star,
  Bookmark,
  ShieldCheck,
  Copy,
  Check,
  CheckCheck,
  EyeOff,
  Eye,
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
  ChevronLeft,
  ChevronRight,
  Sliders,
  PenLine,
  AlertCircle,
  Trash2,
  AlertTriangle,
  Share2,
  Pencil,
  MoreVertical,
  FileDown,
  Bell,
  BellOff,
  Mail,
  MailOpen,
  Archive,
  ArchiveRestore,
  LogOut,
  Megaphone,
} from "lucide-react";
import { api } from "@/lib/client/api";
import { openExternal } from "@/lib/client/external-links";
import { formatBytes } from "@/lib/utils";
import { fetchAttachmentBlob } from "@/lib/client/attachments";
import {
  getSentAttachment,
  getSentAttachmentBlob,
  putSentAttachment,
} from "@/lib/client/sent-attachments";
import { haptic } from "@/lib/client/haptics";
import { toastSuccess, pushToast, toastPending, resolveToast } from "@/lib/client/toast";
import { saveFile } from "@/lib/client/save-file";
import { saveEml, saveMbox } from "@/lib/client/export-mail";
import { FilePreview } from "@/components/FilePreview";
import { isNativeShell } from "@/lib/client/shell";
import {
  setPendingForward,
  takePendingForwardFor,
  peekPendingForwardFor,
  clearPendingForward,
  saveDraftNote,
  getDraftNote,
  clearDraftNote,
  type PendingForward,
} from "@/lib/client/pending-forward";
import { clearPendingShare, clearShareTarget, shareFor } from "@/lib/client/pending-share";
import type {
  AddressDTO,
  AttachmentDTO,
  CalendarEventDTO,
  ContactDTO,
  GroupThreadDTO,
  LinkPreviewDTO,
  MessageDTO,
  QuotePreviewDTO,
  QuoteMessageDTO,
  ThreadDTO,
  TrackingDTO,
} from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { ContactTooltip } from "@/components/ContactTooltip";
import { GroupProfileSheet } from "@/components/GroupProfileSheet";
import { RenameSheet } from "@/components/RenameSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { useCallbackRef } from "@/components/util/useCallbackRef";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose, useScreenBack } from "@/components/util/useBackClose";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useHasFinePointer } from "@/components/util/useIsDesktop";
import { useKeyboardViewport } from "@/components/util/useKeyboardViewport";
import { useDocumentScroll } from "@/components/util/useDocumentScroll";
import { handleComposerSendKey } from "@/components/util/composerSendKeys";
import { avatarColor, contactMatchesQuery, displayNameFor, emailDomainSuggestions, groupMatchesQuery, normalizeSubject } from "@/lib/utils";
import { formatTime, formatDaySeparator, formatListStamp, intlLocale, sameDay } from "@/lib/client/format";
import type { ShelfDraftDTO } from "@/lib/client/local-first";
import { dropThread, getMessages, getThreads, pruneMessages, saveMessages } from "@/lib/client/snapshot";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { fontFamilyFor, dirFor } from "@/lib/prefs/prefs";
import { SelectionFormatBar } from "@/components/ui/SelectionFormatBar";
import { composedBodyHtml } from "@/lib/mail/outgoing";
import { ComposerTools, PAPER, PAPER_INK } from "@/components/ui/ComposerTools";
import {
  clearNewConversation,
  newConversationFor,
  updateNewConversation,
} from "@/lib/client/pending-new";
import { useHeightMorph } from "@/components/util/useHeightMorph";
import { useDragSelect } from "@/components/util/useDragSelect";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import { HtmlBody } from "@/components/email/HtmlBody";
import { LinkedText } from "@/components/email/LinkedText";
import { firstUrl } from "@/lib/mail/linkify";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/ContextMenu";
import { useT, useLocale } from "@/components/prefs/PrefsProvider";
import type { TFunction } from "@/lib/i18n";

// Mirrors the server's outgoing-attachment cap (api/send) so oversize files are
// rejected at pick time instead of after a full upload → 413.
// Email's real ceiling, not an arbitrary app cap: most providers reject a whole
// message over ~25MB, and base64 encoding inflates attachments ~33% on the wire.
// So the RAW bytes we accept must stay under ~25MB/1.37 ≈ 18MB — at 20MB the
// encoded message hit ~27MB and bounced (Gmail >25MB), which read in the chat as a
// failed send / "only the names went". 18MB raw → ~24.7MB encoded, just under.
const MAX_ATTACH_BYTES = 18 * 1024 * 1024;
const MAX_ATTACH_LABEL = "18MB";

// How far (px) a horizontal swipe must travel before it counts as "reply".
const SWIPE_TRIGGER = 56;

// Diameter of the small per-message sender avatar shown beside incoming group
// bubbles. Deliberately tiny — it identifies the speaker without crowding the
// already-narrow bubble column. Continuation bubbles in a run reserve the same
// width (a spacer) so they stay left-aligned under the run's first avatar.
const MSG_AVATAR_SIZE = 28;

// ── Copy-to-clipboard formatting (Telegram-style transcript) ───────────────
// One message copies as just its text; several copy as
// "[DD/MM/YYYY HH:MM] Sender: text" blocks separated by a blank line.
function copyStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${d.getHours()}:${p(d.getMinutes())}`;
}
function bodyForCopy(m: MessageDTO): string {
  return (m.bodyText?.trim() || m.snippet || "").trim();
}
function senderForCopy(m: MessageDTO, t: TFunction): string {
  if (m.direction === "out") return m.fromName?.trim() || t("chat.you2");
  return displayNameFor(m.fromName, m.fromEmail ?? "");
}
function buildCopyText(msgs: MessageDTO[], t: TFunction): string {
  if (msgs.length === 1) return bodyForCopy(msgs[0]);
  return msgs
    .map((m) => `[${copyStamp(m.date)}] ${senderForCopy(m, t)}: ${bodyForCopy(m)}`)
    .join("\n\n");
}

type SendPayload = {
  body: string;
  bodyHtml: string | null;
  replyToMessageId: string | null;
  toOverride?: { address: string; name: string | null }[];
  includeHistory: boolean;
  fromAddress?: string;
  files?: File[];
};

/** What it takes to create a conversation — the payload of a FIRST message. */
type ComposeInput = Parameters<typeof api.compose>[0];

// Sentinel threadId for a brand-new conversation the user is composing into ("create
// & enter"): there's no real thread yet. The chat renders a synthetic empty header
// from the staged forward, and send() creates the real conversation (then replaces
// the route with its real id). Route shape: /chats/{contactId|"new"}/new.
const DRAFT_THREAD_ID = "new";

export function ChatScreen({
  contactId,
  threadId,
  accountEmail: accountEmailProp,
  paneMode = false,
}: {
  contactId: string;
  threadId: string;
  // Optional: the routed page omits it and we read it from context (AccountProvider),
  // so the page needs no server session fetch. The desktop panes still pass it.
  accountEmail?: string;
  // When rendered as the conversation pane of the desktop shell, fill the pane
  // instead of centering as a phone column. Mobile leaves this false (unchanged).
  paneMode?: boolean;
}) {
  const ctxAccount = useAccount();
  const accountEmail = accountEmailProp ?? ctxAccount.email;
  const { prefs, update, t, locale } = usePrefs();
  const router = useRouter();
  // A real mouse/trackpad (desktop). Drives Enter-to-send and the cursor-only
  // affordances; on touch the existing gestures (double-tap, swipe, long-press)
  // stay the primary path. See useIsDesktop's `(hover:hover) and (pointer:fine)`.
  const finePointer = useHasFinePointer();
  // A draft chat for a not-yet-created conversation (forward/reply "create & enter").
  const isDraft = threadId === DRAFT_THREAD_ID;
  const [thread, setThread] = useState<ThreadDTO | null>(null);
  const [contact, setContact] = useState<ContactDTO | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  // The "unread starts here" boundary — the id of the earliest incoming message
  // the user hadn't read when this chat was opened. Captured ONCE per open from
  // the authoritative cached rows (before \Seen is committed) and then frozen, so
  // the divider stays put as bodies load, the read commits, and later polls bring
  // seen=true rows. null = no unread on open (no divider). See the open effect.
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchingBodies, setFetchingBodies] = useState(false);
  const [bodiesError, setBodiesError] = useState(false);
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  // Quote-on-every-reply is the default (real-email behavior); this is the per-chat
  // opt-out. Sticky within the open conversation, reset to ON when you switch chats
  // (the safe/faithful default) — see includeHistory + the composer toggle.
  const [quoteOn, setQuoteOn] = useState(true);
  // "Load older messages" (top of the chat): a fresh/staged sync may not have pulled
  // the earliest history yet, so this fetches the previous window on demand. noOlder
  // hides the button once the backfill reports there's nothing older left.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [noOlder, setNoOlder] = useState(false);
  // Always-current view of `messages`, so a Message-ID lookup (restoring a draft's
  // reply card) reads the latest list even from an async callback captured earlier.
  const messagesRef = useRef<MessageDTO[]>([]);
  // A draft's stashed reply target (In-Reply-To) waiting to be resolved once this
  // thread's messages have loaded — the draft restores faster than the message fetch.
  const pendingReplyMidRef = useRef<string | null>(null);
  // A forward staged in another chat and landed here — shown as a chip above the
  // composer; the user optionally types a note, then send() routes to api.forward.
  const [fwd, setFwd] = useState<PendingForward | null>(null);
  // The little "options" popover on the forward chip (Telegram-style): hide-sender
  // toggle + send-as-file + cancel. Opens above the chip's options button.
  const [fwdMenu, setFwdMenu] = useState(false);
  // Guards the one-shot pending-forward consume against React Strict Mode's
  // double-invoked effect (dev): without it the second run reads null (the first
  // already consumed it) and clears the chip the first run just set. Holds the
  // last threadId we ran the pickup for.
  const consumedForwardRef = useRef<string | null>(null);
  // The same guard for a share handed to this chat: its consume is destructive,
  // and in dev Strict Mode runs the effect twice.
  const consumedShareRef = useRef<string | null>(null);
  // Set by the pickup so the send that follows knows it is a share (and which
  // subject to create a new conversation under).
  const sharedSubjectRef = useRef<string | null>(null);
  // Who a brand-new conversation is being written to. The thread cannot say — it
  // does not exist until this send creates it.
  const sharedToRef = useRef<{ address: string; name: string | null } | null>(null);
  // A forward is slow (IMAP fetch of the source + attachments), and unlike a normal
  // send it shows no optimistic bubble — so without a guard a second tap during the
  // wait fires a duplicate send. `sendingForwardRef` blocks re-entry synchronously
  // (survives the async gap a state update can't), `forwarding` drives the spinner.
  const sendingForwardRef = useRef(false);
  const [forwarding, setForwarding] = useState(false);
  // Blocks a same-burst double-fire of the normal send (key-repeat / synthetic
  // double event) from staging the same message twice before the optimistic
  // editor/files clear re-renders. (The editor empties synchronously, but setFiles
  // is async, so an attachment-only message had a tiny race.)
  const sendStagingRef = useRef(false);
  // The reply chip's options popover (Telegram-style): "reply in another chat".
  const [replyMenu, setReplyMenu] = useState(false);
  const [recipients, setRecipients] = useState<AddressDTO[]>([]);
  const [recipientsDirty, setRecipientsDirty] = useState(false);
  // The bar, readable from an effect cleanup (which sees the state of the
  // render it was created in, not the last one). The parked draft is addressed
  // from here: the bar is what the person can SEE, and the send already treats
  // it as the only truth in a conversation that does not exist yet.
  const recipientsRef = useRef<AddressDTO[]>([]);
  useEffect(() => {
    recipientsRef.current = recipients;
  }, [recipients]);
  // Bumped to flash the recipient bar red when a send is blocked for having no
  // recipients — the static "add at least one" hint is easy to miss mid-type.
  const [recipientFlash, setRecipientFlash] = useState(0);
  const [composerEmpty, setComposerEmpty] = useState(true);
  // A channel (newsletter / mailing list) gets a "leave / mute" footer where a
  // person gets a composer — the way a chat app treats a broadcast you subscribed
  // to. `channelWriting` is the escape hatch: the user asked to write anyway, so
  // the composer comes back for this visit (many lists DO accept replies).
  const [channelWriting, setChannelWriting] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  // Desktop: drag files anywhere onto the conversation to attach them. Touch never
  // fires drag events, so this is naturally desktop-only.
  const [dragOver, setDragOver] = useState(false);
  const [pendingUndo, setPendingUndo] = useState(false);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPayloadRef = useRef<SendPayload | null>(null);
  const pendingRestoreRef = useRef<{
    html: string;
    files: File[];
    replyTo: MessageDTO | null;
  } | null>(null);
  // The id of the optimistic bubble for the currently-held send, so undo can
  // pull it back and a flush can swap it for the real (server-confirmed) row.
  const pendingTempIdRef = useRef<string | null>(null);
  // Payloads of failed sends, kept by their bubble id so "retry" can re-fire them.
  const failedPayloadsRef = useRef<Map<string, SendPayload>>(new Map());
  // The same, for the FIRST message of a conversation that does not exist yet: it
  // is composed, not sent, so it cannot be retried through api.send.
  const draftPayloadsRef = useRef<Map<string, ComposeInput>>(new Map());
  // Ids the user just deleted, so a background poll's union-merge (mergeIn) can't
  // resurrect them: a poll that captured the timeline a moment before the delete
  // would otherwise re-add the message that's no longer on the server.
  const deletedIdsRef = useRef<Set<string>>(new Set());
  // Always the currently-open thread id. Async fetches capture the id they
  // started on and compare against this before writing state, so a response that
  // lands after the user switched threads can't bleed into the wrong chat.
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const [undoLeft, setUndoLeft] = useState(0);
  const undoTickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Separate inputs so the attach menu can steer the OS picker at a specific
  // source: the gallery (image/video), the camera (capture), or any file.
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Draft SHELF: this conversation's OTHER IMAP drafts (email allows several per
  // thread; the composer holds exactly one). Shown as pending "draft" cards pinned
  // above the composer — tap edits (loads into the composer), trash discards.
  const [shelfDrafts, setShelfDrafts] = useState<ShelfDraftDTO[]>([]);
  const [threadDraftsOpen, setThreadDraftsOpen] = useState(false);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState<ShelfDraftDTO | null>(null);
  // Long-press Send → a small menu ("שלח" / "שמור כטיוטה"). Email lets you keep
  // several drafts per conversation; "save as draft" parks the composer text as a
  // draft (mirrored to the real mailbox) and clears the box for the next one.
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  // The expanded composer. Transient by design: it carries no text of its own
  // (the composer holds it), so closing and reopening loses nothing.
  // Expanded editing is a MODE OF THE COMPOSER, not another composer. The
  // same contentEditable is used either way — it owns the draft, the reply
  // target, the send and the undo history, and rebuilding it to show a
  // toolbar would hand all four to a new element and lose the caret, the
  // keyboard and the text in the handover. So nothing is swapped here: the
  // pill grows, a bar and a toolbar appear above the field, and the field
  // itself is painted as paper.
  const [expandedOpen, setExpandedOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  // The subject this conversation will be sent under. It is CHOSEN BEFORE
  // entering (see NameConversation) and only read here, because email cannot
  // honestly offer to change it later: the subject belongs to each message,
  // a delivered one cannot be edited, and sending the next one under a
  // different subject makes Gmail show the other side a second conversation.
  // A field here would have promised otherwise.
  const [draftSubject, setDraftSubject] = useState("");
  // What the person has written in a conversation that does not exist yet,
  // held outside the editor.
  //
  // The draft is parked when they leave, and by then the editor is gone:
  // React detaches refs before it runs an effect's cleanup, so reading
  // editorRef there finds null and the message would be quietly dropped —
  // which is exactly what happened the first time this was measured (no
  // request at all, and nothing in the Drafts folder).
  const draftSnapshotRef = useRef<{ text: string; html: string } | null>(null);
  // The same thing for an ordinary conversation, including the reply target
  // the draft belongs to — see flushDraftSave.
  const composerSnapshotRef = useRef<{ text: string; html: string; replyTo: string | null } | null>(
    null,
  );
  // The pill itself animates between the two sizes (see useHeightMorph). The
  // preview is in the trigger as well: switching to it changes the height too,
  // and without it the box would jump.
  const composerPillRef = useRef<HTMLDivElement | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const sendHoldRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendHeldRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);
  const [identities, setIdentities] = useState<string[]>([]);
  const [fromAddress, setFromAddress] = useState(accountEmail);
  const [error, setError] = useState<string | null>(null);
  // Bumped to re-run the open-thread load — the full-screen "retry" after a
  // deep-link/refresh that found nothing (e.g. a stale or deleted thread).
  const [reloadKey, setReloadKey] = useState(0);

  // Telegram-style multi-select: long-press a bubble to enter, tap to add/remove.
  // Defined up here (before useBackClose, which closes it) to avoid a TDZ.
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Confirm state for deleting the WHOLE open conversation (topic/group), distinct
  // from the per-message confirmDelete above. No busy flag: both deletes close their
  // dialog on confirm and report through a progress toast instead.
  const [confirmDeleteThread, setConfirmDeleteThread] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  // When the forward picker was opened via the reply chip's "reply in another chat"
  // it's mechanically a forward, but the picker reads "הגב ב…" not "העבר אל…".
  const [forwardAsReply, setForwardAsReply] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  // The header overflow (⋮) actions sheet, and the rename sheet it can open.
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuRenaming, setMenuRenaming] = useState(false);
  // Silent members (auto-Bcc'd on every send): the picker to add one, and the
  // sheet to review / remove the current list.
  const [addSilentOpen, setAddSilentOpen] = useState(false);
  const [manageSilentOpen, setManageSilentOpen] = useState(false);
  const enterSelect = useCallback((id: string) => {
    haptic(15); // a firm tap as long-press selection engages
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
  // The same stroke the chat and topic lists have: hold one message and keep
  // going (see useDragSelect). The rows carry `data-select-id`, and the
  // direction comes from whether the held message was already selected — so
  // taking twenty back off is the same gesture as picking twenty.
  const drag = useDragSelect({
    onAdd: (id) => setSelectedIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id))),
    onRemove: (id) =>
      setSelectedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      }),
  });
  const pressSelect = useCallback(
    (id: string) => {
      const wasSelected = selectionMode && selectedIds.has(id);
      if (selectionMode) toggleSelect(id);
      else enterSelect(id);
      drag.begin(id, wasSelected ? "clear" : "select");
    },
    [selectionMode, selectedIds, toggleSelect, enterSelect, drag],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  /*
   * WHO SCROLLS THIS CHAT: the box, or the page?
   *
   * In a browser it is the box — a fixed-height screen with the messages
   * scrolling inside it, which is what the desktop three-pane shell is built
   * on. In the Android app the PAGE scrolls instead and the bars float over it,
   * because that is the only shape the phone's long screenshot can photograph
   * (useDocumentScroll says why, at length). The DOM is the same either way;
   * only the layout differs — so everything below that reads or moves the
   * scroll asks scroller() instead of naming the box, and the two shapes share
   * one piece of code.
   *
   * scrollRef is still the right thing to ASK FOR ELEMENTS (the bubbles are
   * inside it in both shapes). It is the wrong thing to ask for scrollTop.
   */
  const docScroll = useDocumentScroll();
  const scroller = useCallback(
    (): HTMLElement | null =>
      docScroll ? (document.scrollingElement as HTMLElement | null) : scrollRef.current,
    [docScroll],
  );
  // The topmost bubble + its viewport position, captured just before older messages
  // prepend, so the view stays anchored on that exact bubble (applied in a layout
  // effect). Element-anchored (not a scrollHeight delta) so it survives the button
  // unmounting and rows landing above it. loadingOlderRef is a synchronous re-entry
  // guard — the disabled state lags a render, so a fast double-tap would double-fire.
  const olderAnchorRef = useRef<{ mid: string; top: number } | null>(null);
  const loadingOlderRef = useRef(false);
  // The composer + its panels float over the message canvas (absolute, see the
  // footer wrapper below) so bubbles peek behind the translucent glass bar while
  // scrolling. We measure the footer's live height and reserve it as the scroll
  // area's bottom padding, so the last message can still settle fully above the
  // composer instead of hiding under it. Height is dynamic — toolbar rows,
  // advanced mode, reply preview, attachments, the recipient bar — hence the
  // ResizeObserver rather than a fixed value.
  const footerRef = useRef<HTMLDivElement>(null);
  const [footerHeight, setFooterHeight] = useState(0);
  // Whether to show the "jump to latest" pill — true once the user has scrolled
  // up far enough that the newest messages are off-screen.
  const [showJumpDown, setShowJumpDown] = useState(false);
  useEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    const measure = () => setFooterHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Jump-to-message: when we arrive from a mailbox-search hit (…?m=<id>), this
  // holds the target message id until the thread has rendered it, and suppresses
  // the open-time scroll-to-bottom so we land ON the match instead of the latest.
  const jumpTargetRef = useRef<string | null>(null);
  const suppressAutoScrollRef = useRef(false);
  // Fit the chat to the space above the keyboard so opening it doesn't pan the
  // view (background + bubbles) off-screen — see the hook for the why.
  const screenRef = useRef<HTMLDivElement>(null);
  // Whether the thread is parked at its foot — kept live by the scroll handler so
  // the keyboard callback can consult the state from *before* the keyboard opened.
  const atBottomRef = useRef(true);
  // Last seen scrollTop, used to tell a *user* scroll-up apart from a layout
  // growth. When a bubble grows (skeleton→body, image decode, a fresh send) the
  // column gets taller while scrollTop stays put — that reads as "far from foot"
  // by geometry alone and would wrongly unstick us, so the foot-pin observer
  // below stands down and the latest message is left buried. We only release the
  // pin when scrollTop actually *decreases* (a genuine drag toward history).
  const lastScrollTopRef = useRef(0);
  // Live "is the soft keyboard actually up?" flag, kept by the viewport hook
  // below. The DOM can't be trusted for this on mobile: dismissing the keyboard
  // (back gesture / swipe-down) leaves the composer as document.activeElement,
  // so a focus check would read "open" when it's visually closed. The visual
  // viewport inset is the real signal — used to keep the send / send-now / undo
  // taps neutral toward the keyboard (never pop it open, never dismiss it).
  const keyboardOpenRef = useRef(false);
  // When the keyboard opens the surface is clamped to the space above it: the
  // message list shrinks by the keyboard's height while its scrollTop is left
  // untouched, so a thread that was parked at the foot now has the keyboard-sized
  // gap below its last bubble — stranding it behind the keyboard. Re-pin to the
  // latest message so the bubbles rise with the composer. We gate on the foot
  // state captured *before* the clamp (atBottomRef, not a fresh isNearBottom()
  // which the clamp has already thrown off) so a user reading scrollback isn't
  // yanked down. On close, the same re-pin keeps the foot in view.
  useKeyboardViewport(screenRef, true, (open) => {
    keyboardOpenRef.current = open;
    if (atBottomRef.current) scrollToBottom();
  });

  // Make an action button (send / send-now / undo) neutral toward the on-screen
  // keyboard. Only hold the editor's focus (preventing the tap from stealing it)
  // when the keyboard is actually up, so it stays up; when it's down, let the tap
  // proceed so the still-focused composer can't re-pop the keyboard open. With a
  // mouse there's no on-screen keyboard to manage — always keep the composer
  // focused, so click-to-send doesn't strand the caret outside the box (the only
  // send path for desktop users who turn the Enter-to-send pref off).
  const keepKeyboardNeutral = useCallback(
    (e: React.MouseEvent) => {
      if (keyboardOpenRef.current || finePointer) e.preventDefault();
    },
    [finePointer],
  );

  // This chat's parent in the spine — used by the header chevron (Header's
  // backHref) and as the cold-deep-link fallback. A 1:1 topic sits under the
  // contact's topic list; a group has no topic list of its own, so its parent is
  // the inbox. (Normal in-app Back just pops native history back to wherever you
  // came from, which is already this parent.)
  const isGroup = thread?.isGroup ?? false;
  const parentHref = isGroup ? "/chats" : `/chats/${contactId}`;

  // The device Back button closes the in-chat search bar (like its own ✕) before
  // it would ever leave the chat — mirroring the on-screen affordance.
  useBackClose(() => {
    setSearchOpen(false);
    setChatQuery("");
  }, searchOpen);

  // The device Back button also leaves selection mode before exiting the chat.
  useBackClose(exitSelect, selectionMode);

  // ...and leaves expanded editing before that: it is a mode of the composer,
  // not a place, so Back puts the row back rather than the person out of the
  // conversation. The preview is a mode inside it, and goes first.
  useBackClose(() => {
    if (previewHtml !== null) {
      closePreview();
      return "keep";
    }
    setExpandedOpen(false);
  }, expandedOpen);

  useHeightMorph(composerPillRef, `${expandedOpen}:${previewHtml !== null}`);

  // The preview leaves the way it came — the app's one exit path, so it can
  // never blink out of existence.
  const { closing: previewClosing, requestClose: closePreview } = useAnimatedClose(() =>
    setPreviewHtml(null),
  );

  /**
   * Leave expanded editing.
   *
   * The preview goes with it, always. It is a MODE INSIDE the page, and the
   * page is the only thing that can switch it off: left behind, it keeps
   * covering the field (which is hidden while it shows) with no bar left to
   * turn it off — a composer that cannot be typed in until the screen is
   * rebuilt.
   */
  function leaveExpanded() {
    // Straight out, no fade: the whole page is collapsing into the row behind
    // it, and a preview fading inside a box that is already shrinking is two
    // animations arguing.
    setPreviewHtml(null);
    setExpandedOpen(false);
  }

  // Let the native browser Back walk back up the spine (this just clears any
  // stale Back-guard the screen we came from left armed — see useScreenBack).
  // Back from a chat pops to wherever it sits under: the contact's topic list,
  // or the inbox for a group.
  useScreenBack();

  function scrollToBottom(behavior: ScrollBehavior = "auto") {
    // While a search jump is pending, the open-time auto-scrolls would yank the
    // view to the latest message and bury the match — hold them until we've landed.
    if (suppressAutoScrollRef.current) return;
    // Scroll the container to its true maximum rather than aligning a bottom
    // sentinel via scrollIntoView. The sentinel sits ABOVE the reserved
    // footerHeight padding, so block:"end" stops footerHeight short of the real
    // foot — leaving the newest bubble tucked behind the floating composer.
    // Scrolling to scrollHeight consumes that reserved padding, so the last
    // message settles flush just above the composer.
    requestAnimationFrame(() => {
      const el = scroller();
      if (el) el.scrollTo({ top: el.scrollHeight, behavior });
    });
  }

  // "Load older messages": run a backfill window, then re-read the thread. The rows
  // prepend, so we capture the scroll geometry right before the state update and
  // restore it in the layout effect below — the user stays on the bubble they were
  // reading instead of being thrown to the top.
  async function loadOlder() {
    if (loadingOlderRef.current || noOlder) return;
    loadingOlderRef.current = true;
    const tid = threadId;
    setLoadingOlder(true);
    try {
      const res = await api.syncOlder();
      if (threadIdRef.current !== tid) return;
      // Fetch WITH bodies (markRead stays false — don't confirm reads on backfill):
      // the older bubbles must render at full height right away, or they'd paint as
      // skeletons and the scroll anchor would be measured against the short skeletons.
      const cached = await api.messages(tid, true, false);
      if (threadIdRef.current !== tid) return;
      const el = scrollRef.current;
      if (el) {
        // Anchor to the topmost rendered bubble's viewport position (the button carries
        // no data-mid, so it's excluded — its unmount can't skew the anchor). Also drop
        // the at-bottom flag so the foot-pin ResizeObserver doesn't yank us to the
        // bottom while the older rows land (it fires on the growth before onScroll runs).
        const firstBubble = el.querySelector<HTMLElement>("[data-mid]");
        const mid = firstBubble?.getAttribute("data-mid") ?? null;
        olderAnchorRef.current = mid
          ? { mid, top: firstBubble!.getBoundingClientRect().top }
          : null;
        atBottomRef.current = false;
      }
      // mergeIn (not setMessages): a raw replace would wipe optimistic/failed sends that
      // live only in React state (not the cache), orphaning their retry payloads.
      mergeIn(cached.messages);
      saveMessages(accountEmail, tid, cached.thread, cached.contact, cached.messages);
      if (res.done) setNoOlder(true);
    } catch {
      // A backfill/read failure surfaces via the global error toast (the req layer);
      // swallow here so the unawaited onClick handler never rejects unhandled.
    } finally {
      loadingOlderRef.current = false;
      if (threadIdRef.current === tid) setLoadingOlder(false);
    }
  }

  // Re-anchor the scroll after older rows prepend (see loadOlder): shift scrollTop by
  // how far the anchored bubble moved, so it stays under the same point on screen —
  // robust to the rows AND the "load older" button changing the height above it. Guarded
  // by the ref, so it's inert on every other message update (sends, polls).
  useLayoutEffect(() => {
    const anchor = olderAnchorRef.current;
    if (!anchor) return;
    olderAnchorRef.current = null;
    const el = scroller();
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(anchor.mid)}"]`);
    if (el && target) el.scrollTop += target.getBoundingClientRect().top - anchor.top;
  }, [messages]);

  // Keep the foot pinned while the thread grows under us. On open we scroll to
  // the latest bubble, but that happens over the *skeleton* — small placeholder
  // bubbles. A beat later the real bodies (and their images) arrive and the
  // bubbles grow taller, pushing the foot below the viewport and stranding the
  // user mid-thread. A single rAF re-pin can't catch the late growth (images
  // decode after their own load). A ResizeObserver on the message column re-pins
  // to the bottom on *every* growth, but only while the user is parked at the
  // foot (atBottomRef) and no search-jump is pending — so someone reading
  // scrollback is never yanked down.
  const pinObserverRef = useRef<ResizeObserver | null>(null);
  const observeContent = useCallback((node: HTMLDivElement | null) => {
    pinObserverRef.current?.disconnect();
    pinObserverRef.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current && !suppressAutoScrollRef.current) {
        const el = scroller();
        if (el) el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(node);
    pinObserverRef.current = ro;
  }, []);

  // Read the search-jump target once on mount and arm the scroll suppression. A
  // safety timer releases it if the target never materializes (e.g. it lives in an
  // older, not-yet-loaded slice of history), so normal autoscroll isn't stuck off.
  useEffect(() => {
    const mid = new URLSearchParams(window.location.search).get("m");
    if (!mid) return;
    jumpTargetRef.current = mid;
    suppressAutoScrollRef.current = true;
    // Strip the param so a refresh / Back doesn't re-trigger the jump.
    window.history.replaceState(null, "", window.location.pathname);
    const giveUp = setTimeout(() => {
      jumpTargetRef.current = null;
      suppressAutoScrollRef.current = false;
    }, 4000);
    return () => clearTimeout(giveUp);
  }, []);

  // Once the thread has rendered the target message, scroll to it and flash it.
  useEffect(() => {
    const mid = jumpTargetRef.current;
    if (!mid || loading) return;
    if (!messages.some((m) => m.id === mid)) return; // not in the loaded window yet
    jumpTargetRef.current = null;
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-mid="${CSS.escape(mid)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.classList.add("search-flash");
      setTimeout(() => el?.classList.remove("search-flash"), 1600);
    });
    // Re-enable autoscroll shortly after, once the open-time scroll calls have run.
    setTimeout(() => {
      suppressAutoScrollRef.current = false;
    }, 1200);
  }, [loading, messages]);

  // Land on the unread line when opening a chat with unread mail (Telegram-style):
  // pin the "unread starts here" divider to the top so the new messages sit below
  // it. Only runs while WE own the suppression (the capture in the open effect armed
  // it); a search-jump owning the scroll, or the user taking over, both leave it off.
  // We re-pin on every render while bodies stream in (the column grows above the
  // line, like the bottom-pin), then hand scrolling back once they've settled.
  useEffect(() => {
    if (!firstUnreadId || loading) return;
    if (!suppressAutoScrollRef.current || jumpTargetRef.current) return;
    if (!messages.some((m) => m.id === firstUnreadId)) return; // not rendered yet
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-unread-line="1"]`);
      el?.scrollIntoView({ behavior: "auto", block: "start" });
    });
    // Bodies have stopped growing the column — release the scroll back to the user.
    // The bottom-pin won't yank down: we're parked on the line, not at the foot.
    if (!fetchingBodies) {
      const id = setTimeout(() => {
        suppressAutoScrollRef.current = false;
      }, 400);
      return () => clearTimeout(id);
    }
  }, [firstUnreadId, loading, fetchingBodies, messages]);

  /*
   * The thread moved. Who moved it — a finger, a keyboard, or the system taking
   * a long screenshot — does not matter here; where it now sits does.
   *
   * Hoisted out of the element because in document-scroll mode the box does not
   * fire this at all: the PAGE does, and the listener below hands it the same
   * work.
   */
  const onScrolled = useCallback(() => {
    const el = scroller();
    if (!el) return;
    const st = el.scrollTop;
    // Only a genuine upward drag (scrollTop shrinks) releases the foot-pin;
    // returning near the foot re-arms it. A pure content growth leaves
    // scrollTop unchanged, so the flag — and the pin — survive it.
    if (st < lastScrollTopRef.current - 4) {
      atBottomRef.current = false;
    } else if (el.scrollHeight - st - el.clientHeight < 120) {
      atBottomRef.current = true;
    }
    lastScrollTopRef.current = st;
    // Reveal the "jump to latest" pill once the foot is well out of view
    // (a generous margin so it doesn't flicker near the bottom).
    const farUp = el.scrollHeight - st - el.clientHeight > 400;
    setShowJumpDown((prev) => (prev === farUp ? prev : farUp));
  }, [scroller]);

  // In document-scroll mode the scroll event belongs to the page, not the box.
  useEffect(() => {
    if (!docScroll) return;
    window.addEventListener("scroll", onScrolled, { passive: true });
    return () => window.removeEventListener("scroll", onScrolled);
  }, [docScroll, onScrolled]);

  function isNearBottom(): boolean {
    const el = scroller();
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
      // Honor just-deleted ids — a poll mid-delete must not re-add them.
      for (const id of deletedIdsRef.current) map.delete(id);
      return [...map.values()].sort((a, b) => a.orderAt - b.orderAt || a.id.localeCompare(b.id));
    });
  }

  // Build the optimistic bubble for a just-sent message — shown instantly with a
  // "sending" clock, before the server confirms. It carries the same recipients
  // (so the cast-diff lines don't spuriously fire) and the explicit reply target.
  function buildOptimistic(
    tempId: string,
    bodyText: string,
    bodyHtml: string | null,
    replyParent: MessageDTO | null,
    attached: File[],
  ): MessageDTO {
    // The files are described from the File objects themselves, and their bytes are
    // stashed under this bubble's temp id — the same cache a just-sent message uses
    // while its Sent UID is still unreconciled. So the chips and the image previews
    // are there the instant the bubble is, instead of a lone paperclip and a body
    // that was the filenames joined with commas (the text part of a mail cannot be
    // empty, so a files-only send falls back to them — for the WIRE, never for the
    // screen).
    const attachments: AttachmentDTO[] = attached.map((f, i) => ({
      index: i,
      filename: f.name,
      contentType: f.type || "application/octet-stream",
      size: f.size,
      // No download endpoint yet: this message is not in the mailbox. The chip
      // reads the stashed bytes instead, and tolerates an empty url.
      url: "",
    }));
    attached.forEach((f, i) => putSentAttachment(tempId, i, f));
    return {
      id: tempId,
      threadId,
      // Not in the mailbox yet — the Sent copy is reconciled later, and until
      // then there is nothing to export.
      mailbox: null,
      imapUid: null,
      direction: "out",
      fromEmail: fromAddress,
      fromName: null,
      to: recipients,
      cc: [],
      subject: thread?.subject ?? null,
      date: Date.now(),
      orderAt: Date.now(), // sent now → orders at the bottom (newest) like a real arrival
      snippet: bodyText.slice(0, 100),
      attachments,
      bodyText,
      bodyHtml,
      quoted: null,
      quotedHtml: false,
      quotedPreview: null,
      quoteChain: [],
      hasBody: true,
      seen: true,
      flagged: false,
      hasAttachments: attached.length > 0,
      inReplyTo: replyParent?.messageId ?? null,
      messageId: null,
      verified: false,
      otp: null,
      calendar: null,
      rsvpStatus: null,
      tracking: null,
      amount: null,
      sendState: "sending",
    };
  }

  // Swap an optimistic bubble for the real, server-confirmed row (drops the temp).
  function settleOptimistic(tempId: string | null, message: MessageDTO) {
    setMessages((prev) => {
      const map = new Map<string, MessageDTO>();
      for (const m of prev) if (m.id !== tempId) map.set(m.id, m);
      map.set(message.id, message);
      return [...map.values()].sort((a, b) => a.orderAt - b.orderAt || a.id.localeCompare(b.id));
    });
  }

  // Mark an optimistic bubble as failed (keeps it on screen with a retry control).
  function failOptimistic(tempId: string | null) {
    if (!tempId) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === tempId ? { ...m, sendState: "failed" } : m)),
    );
  }

  // Re-fire a failed send (its payload was stashed by id when it failed).
  function retrySend(tempId: string) {
    // A failed FIRST message has no conversation to send into — it has to be
    // composed again, which creates the conversation as the first attempt would.
    const draft = draftPayloadsRef.current.get(tempId);
    if (draft) {
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, sendState: "sending" } : m)),
      );
      void sendDraft(draft, tempId);
      return;
    }
    const payload = failedPayloadsRef.current.get(tempId);
    if (!payload) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === tempId ? { ...m, sendState: "sending" } : m)),
    );
    api
      .send({ threadId, contactId, ...payload })
      .then(({ message }) => {
        failedPayloadsRef.current.delete(tempId);
        settleOptimistic(tempId, message);
      })
      .catch(() => failOptimistic(tempId));
  }

  // Load cached messages instantly, then open the thread (pull bodies + mark read).
  useEffect(() => {
    let alive = true;
    // New thread: drop the previous chat's unread boundary so its divider can't
    // leak onto this one before we recompute below.
    setFirstUnreadId(null);
    // "Write anyway" is a decision about THIS channel; a different chat starts
    // from its own footer again.
    setChannelWriting(false);
    setLeaveConfirm(false);
    // Draft chat ("create & enter"): no real thread exists yet, so there's nothing
    // to fetch. Build a synthetic empty header from the staged forward (peeked, not
    // consumed — the chip-pickup effect consumes it) and stop. send() creates the
    // real conversation and replaces the route.
    if (isDraft) {
      // Two things open a draft chat: a forward's "create & enter", and a share
      // aimed at a new conversation. Either way the header is built from whoever
      // the payload says it is going to — there is no thread to ask yet.
      const p = peekPendingForwardFor(threadId);
      const sh = shareFor(threadId);
      // ...and a conversation started from a contact or a topic list, which is
      // the ordinary way in: pick who it is with, land in the empty chat.
      const fresh = newConversationFor(contactId);
      const to = p?.draftTo?.[0] ?? sh?.recipient ?? fresh?.to[0];
      // The header reads like any other chat: the conversation on top, who it is
      // with underneath. The share carries the name just typed for it; a forward
      // brings its own label.
      // Nothing staged, nothing forwarded, nothing shared: there is no
      // conversation here and no way to make one — a reload, or Android
      // restoring the WebView, lands exactly here. Go back up the spine
      // instead of rendering a nameless chat that refuses every send.
      if (!to) {
        router.replace(parentHref);
        return;
      }
      const label = p?.draftTitle || fresh?.title || to?.name || to?.address || "";
      setContact({
        id: contactId,
        email: to?.address ?? "",
        name: label || (to?.address ?? ""),
        customName: null,
        avatarColor: "#9ca3af",
        lastMessageAt: null,
        lastSnippet: null,
        messageCount: 0,
        threadCount: 0,
        unreadCount: 0,
        senderType: "person",
        pinned: false,
        muted: false,
        archived: false,
        snoozedUntil: null,
        canUnsubscribe: false,
        unsubscribedAt: null,
        hasDirect: false,
        inInbox: true,
      });
      setThread({
        id: DRAFT_THREAD_ID,
        contactId,
        subject: sh?.target?.subject || fresh?.subject || null,
        customName: null,
        snippet: null,
        lastMessageAt: null,
        messageCount: 0,
        unreadCount: 0,
        // Everyone, not just the first: the bar below shows all of them and
        // the naming step already called it a group. With one participant the
        // header offered a 1:1 profile sheet listing one person while the bar
        // listed three, and the subtitle's tooltip revealed only the first
        // address.
        participants: fresh?.to.length
          ? fresh.to.map((r) => ({ name: r.name, address: r.address }))
          : to
            ? [{ name: to.name, address: to.address }]
            : [],
        isGroup: (fresh?.to.length ?? 0) > 1,
        muted: false,
        archived: false,
        inInbox: true,
        silentBcc: [],
      });
      setMessages([]);
      setLoading(false);
      return () => {
        alive = false;
      };
    }
    // Paint the persisted snapshot first (plain-text bubbles, zero network) so the
    // chat opens instantly on a return visit and stays readable if the connection
    // is down; the fetch below then replaces it with the real rows and rich bodies.
    const snap = getMessages(accountEmail, threadId);
    let shown = false;
    if (snap) {
      setThread(snap.thread);
      setContact(snap.contact);
      setMessages(snap.messages);
      setLoading(false);
      shown = true;
      scrollToBottom();
    } else {
      setLoading(true);
      setMessages([]);
    }
    setBodiesError(false);
    (async () => {
      try {
        // No snapshot → paint INSTANTLY from the local OPFS rows (plain-text bubbles)
        // before the relay-thread round-trip, so a first-ever open isn't a multi-second
        // blank. `cached` (relay, server-serialized rich bodies) replaces it a beat later.
        if (!shown) {
          const localPaint = await api.messagesLocal(threadId);
          if (!alive) return;
          if (localPaint && localPaint.messages.length) {
            setThread(localPaint.thread);
            setContact(localPaint.contact);
            setMessages(localPaint.messages);
            setLoading(false);
            shown = true;
            scrollToBottom();
          }
        }
        const cached = await api.messages(threadId, false);
        if (!alive) return;
        setThread(cached.thread);
        setContact(cached.contact);
        setMessages(cached.messages);
        saveMessages(accountEmail, threadId, cached.thread, cached.contact, cached.messages);
        setLoading(false);
        shown = true;
        // Freeze the "unread starts here" boundary for this open: the earliest
        // incoming message still unseen in the authoritative cached rows (computed
        // before the read commits below). Frozen via state: later renders/polls never
        // move it. When there's a boundary (and no search-jump owns the scroll),
        // land ON the line instead of the foot, reusing the search-jump suppression
        // so the bottom-scroll + bottom-pin stand down (see the unread-scroll effect).
        const firstUnread = cached.messages.find(
          (m) => m.direction === "in" && !m.seen,
        );
        setFirstUnreadId(firstUnread?.id ?? null);
        if (firstUnread && !jumpTargetRef.current && !suppressAutoScrollRef.current) {
          suppressAutoScrollRef.current = true;
        }
        scrollToBottom();

        const needsBodies = cached.messages.some((m) => !m.hasBody);
        const needsRead = cached.messages.some((m) => !m.seen);
        if (needsBodies) {
          setFetchingBodies(true);
          const stick = isNearBottom();
          // markRead=false: a body fetch must NOT confirm the read, because the user
          // can back out to another chat while it's still loading — that request
          // finishes server-side regardless, so marking here would falsely confirm a
          // message they never saw.
          const full = await api.messages(threadId, true, false);
          if (!alive) return;
          mergeIn(full.messages);
          setThread(full.thread);
          setContact(full.contact);
          setBodiesError(!!full.bodiesError);
          // Keep the snapshot's bubbles in sync with the freshly fetched bodies.
          saveMessages(accountEmail, threadId, full.thread, full.contact, full.messages);
          if (stick) scrollToBottom();
        }
        // Now—and only now—the messages are loaded AND we're still on this thread
        // (every await above bails on `!alive`). THIS is when the user actually got to
        // read them, so commit the read: flip \Seen, drop the badge, auto-send any
        // pending MDN. Backing out mid-load short-circuits before we reach here.
        if (needsRead && alive) {
          void api.messages(threadId, false, true, false).catch(() => {});
        }
      } catch (e) {
        // Don't throw the user to a hard error when we're simply offline (the global
        // banner already says so) or when there's already a cached thread on screen —
        // only surface a real failure that left us with nothing to show.
        const offline = typeof navigator !== "undefined" && !navigator.onLine;
        if (!alive || offline) {
          // nothing to say: we're gone, or the offline banner already owns it
        } else if (!shown) {
          setError(e instanceof Error ? e.message : t("chat.loadFailed"));
        } else {
          // Something IS painted — but it's the SNAPSHOT / local plain-text paint
          // (bodyHtml deliberately null there), not the real serialized bodies. A
          // silent swallow here leaves a rich HTML mail sitting on screen as a wall
          // of plain text, indistinguishable from a message that really is plain
          // text — with no error and no way back. Reuse the bodies strip so the
          // failure is visible AND retryable, exactly like a server-side
          // bodiesError (which this — a relay timeout / 502 — is the client twin of).
          setBodiesError(true);
        }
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
    // reloadKey lets the full-screen error offer a real retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, accountEmail, reloadKey]);

  // Retry the body/read fetch after an IMAP hiccup.
  async function retryBodies() {
    setBodiesError(false);
    setFetchingBodies(true);
    const tid = threadId;
    try {
      const full = await api.messages(threadId, true, false);
      if (threadIdRef.current !== tid) return; // switched away — drop stale result
      mergeIn(full.messages);
      setBodiesError(!!full.bodiesError);
      // A manual retry means the user is here and waiting — commit the read now that
      // the bodies arrived (the body fetch above deliberately didn't).
      if (full.messages.some((m) => !m.seen)) {
        void api.messages(threadId, false, true, false).catch(() => {});
      }
    } catch {
      if (threadIdRef.current === tid) setBodiesError(true);
    } finally {
      if (threadIdRef.current === tid) setFetchingBodies(false);
    }
  }

  // Sync + reload this thread. Shared by the background poll and the manual
  // refresh button; `manual` adds a spinner and a short result note. Returns
  // whether the sync succeeded, so the poll can back off after failures.
  const pollingRef = useRef(false);
  const refresh = useCallbackRef(async (manual: boolean): Promise<boolean> => {
    if (threadId === DRAFT_THREAD_ID) return true; // draft chat — nothing to sync yet
    if (pollingRef.current) return true; // a poll is already in flight — no-op
    if (!manual && document.visibilityState !== "visible") return true;
    pollingRef.current = true;
    const tid = threadId; // the thread this refresh is for; bail if it changes
    if (manual) {
      setRefreshing(true);
      setSyncNote(null);
    }
    try {
      const { newCount, changes } = await api.sync();
      // Skip the re-fetch/re-resolve ONLY when nothing changed on the server — no new
      // mail AND no flag updates (read receipts ✓✓, bounces) AND no deletes. This both
      // avoids churning blob URLs every idle 12s tick AND still re-renders a flag-only
      // change (e.g. the recipient just read your message). Manual always refetches.
      if (!manual && newCount === 0 && !changes.flags && !changes.deletes) return true;
      const stick = isNearBottom();
      const full = await api.messages(tid, newCount > 0, false);
      if (threadIdRef.current !== tid) return true; // switched away — drop stale data
      mergeIn(full.messages);
      setThread(full.thread);
      setContact(full.contact);
      if (newCount > 0 && (stick || manual)) scrollToBottom("smooth");
      // New mail landed in the chat the user is actively looking at (this poll only
      // runs while visible, and we're still on `tid`) → mark it read, like WhatsApp.
      if (newCount > 0) {
        void api.messages(tid, false, true, false).catch(() => {});
      }
      if (manual)
        setSyncNote(newCount > 0 ? t("chat.syncAdded", { count: newCount }) : t("chat.syncNone"));
      return true;
    } catch {
      if (manual) setSyncNote(t("chat.refreshFailed"));
      return false; // background tick: next run retries, with backoff
    } finally {
      pollingRef.current = false;
      if (manual) setRefreshing(false);
    }
  });

  // Live updates: poll for new mail while the chat is open. Skips while the tab is
  // hidden or the device is offline, and backs off exponentially after consecutive
  // failures so a dead/unreachable server isn't hammered every 25s.
  //
  // NOTE: this is FOREGROUND delivery only — it runs while the app is open and
  // visible (each tick warms the pooled IMAP connection, so polls stay cheap).
  //
  // Delivery while the app is CLOSED now exists, and it is a different mechanism
  // entirely: the Android build holds IMAP IDLE inside the app itself (see
  // api/native/wait-for-mail and MailWatchService) with no server and no push.
  // This poll is still what keeps an OPEN chat current.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let fails = 0;
    // Active-chat cadence: short, because the pooled IMAP connection keeps each poll
    // cheap (no re-connect). Must stay well under the pool's idle TTL so consecutive
    // polls reuse the same warm connection. Backoff stretches it out after failures.
    const BASE = 12_000;
    const MAX = 5 * 60_000;
    const isLive = () =>
      document.visibilityState === "visible" &&
      !(typeof navigator !== "undefined" && !navigator.onLine);
    const tick = async () => {
      if (cancelled) return;
      if (isLive()) {
        const ok = await refresh(false);
        fails = ok ? 0 : Math.min(fails + 1, 5);
      }
      if (cancelled) return;
      timer = setTimeout(() => void tick(), Math.min(BASE * 2 ** fails, MAX));
    };
    // Opened from a notification? Then the whole point is a message that just
    // arrived, and waiting out a twelve-second first tick shows the user a
    // conversation without it — which reads as the notification having lied.
    if (consumeOpenedByNotification()) {
      void refresh(false);
    }
    timer = setTimeout(() => void tick(), BASE);
    // Returning to the tab shouldn't wait up to a full interval to catch up — poll
    // at once (through the same guarded refresh, so a mid-flight tick is a no-op),
    // and clear the backoff since the user is back and engaged.
    const onVisible = () => {
      if (cancelled || !isLive()) return;
      fails = 0;
      void refresh(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Auto-dismiss the manual-refresh note after a few seconds.
  useEffect(() => {
    if (!syncNote) return;
    const timer = setTimeout(() => setSyncNote(null), 3000);
    return () => clearTimeout(timer);
  }, [syncNote]);

  // Escape leaves selection mode (desktop).
  useEffect(() => {
    if (!selectionMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitSelect();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectionMode, exitSelect]);

  // Restore the per-thread draft (and clear the composer when switching threads).
  useEffect(() => {
    let alive = true;
    // Cancel a pending autosave from the previous thread — otherwise it fires
    // after the switch and writes the new thread's text into the old draft.
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    if (editorRef.current) editorRef.current.innerHTML = "";
    setComposerEmpty(true);
    setReplyTo(null); // a freshly-opened thread starts without a reply reference
    setQuoteOn(true); // quoting resets to the default ON when you switch conversations
    setNoOlder(false); // re-offer "load older" in the freshly-opened conversation
    // Clear a load-older that was still in flight when we left the previous thread —
    // its finally is guarded on the (now-changed) tid, so without this the button would
    // stay stuck "Loading…"/disabled in this and every subsequently opened thread.
    loadingOlderRef.current = false;
    setLoadingOlder(false);
    pendingReplyMidRef.current = null;
    // A draft chat ("create & enter") has no real thread for an OPFS draft — its note
    // lives in sessionStorage (like the pending-forward that created it). Restore it so
    // a typed note survives navigating away / reload until the conversation is created.
    if (isDraft) {
      const note = getDraftNote();
      if (note && editorRef.current) {
        editorRef.current.innerHTML = note;
        setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
      }
      return;
    }
    api
      .getDraft(threadId)
      .then((r) => {
        if (!alive) return;
        // A share landed here while this was in flight: it put its text (and
        // its files) in the composer, and this answer is older than that. It
        // used to win, so a share into a conversation that had an old draft
        // silently became that draft — sent with the shared files attached.
        if (consumedShareRef.current === threadId) return;
        if (r.html && editorRef.current) {
          editorRef.current.innerHTML = r.html;
          setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
        }
        // Restore the draft's "reply" reference: resolve now if messages are already
        // loaded, else stash it for the messages-loaded bridge below.
        const mid = r.replyToMessageId;
        if (!mid) return;
        const found = findMessageByMid(mid);
        if (found) setReplyTo(found);
        else pendingReplyMidRef.current = mid;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [threadId]);

  // Keep the messages ref current + resolve a stashed draft reply target once this
  // thread's messages arrive (one attempt against the loaded batch; missing → no card).
  useEffect(() => {
    messagesRef.current = messages;
    const mid = pendingReplyMidRef.current;
    if (!mid || messages.length === 0) return;
    pendingReplyMidRef.current = null;
    const found = findMessageByMid(mid);
    if (found) setReplyTo(found);
  }, [messages]);

  // NOTE: mirroring the composer into the real IMAP Drafts mailbox is now an EXPLICIT
  // action — long-press Send → "שמור כטיוטה" (saveAsDraft). The old auto-on-hide mirror
  // was removed: it silently pushed casual half-typed text into the real Drafts folder,
  // and on Gmail (All-Mail contains drafts) that copy synced back and rendered as a SENT
  // bubble — the "ghost message" bug. In-progress typing now stays purely local (the
  // OPFS `drafts` autosave below) until the user deliberately saves or sends it.

  // Load the draft SHELF for this thread — reads the throttled Drafts snapshot,
  // so this costs no IMAP round-trip of its own on every chat open.
  useEffect(() => {
    let alive = true;
    setShelfDrafts([]);
    setConfirmDeleteDraft(null);
    if (isDraft) return; // a "new" draft chat has no real thread to match against
    // Drafts from any source (reply-drafts, or ones authored in Gmail) show as CARDS —
    // the ingest never fills the composer — so this just loads the card list.
    api
      .getShelfDrafts(threadId)
      .then((list) => {
        if (alive) setShelfDrafts(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [threadId, isDraft]);

  // Swap a shelf draft into the composer. Order matters: flush the composer's
  // latest keystrokes to the local row (the autosave is debounced), mirror that
  // row to IMAP so the current draft survives on the shelf, and only then load
  // the picked draft. A failure aborts before anything is overwritten.
  async function adoptShelfDraft(d: ShelfDraftDTO) {
    setThreadDraftsOpen(false);
    // Captured BEFORE we swap: the reply target of the draft being parked, so its own
    // In-Reply-To is preserved in the mailbox (not misfiled to the last message).
    const parkedReplyId = replyTo?.messageId ?? null;
    try {
      const el = editorRef.current;
      if (el && (el.innerText ?? "").trim())
        await api.saveDraft(threadId, el.innerHTML, parkedReplyId);
      await api.adoptShelfDraft(threadId, d, parkedReplyId);
      if (editorRef.current) {
        editorRef.current.innerHTML = d.html;
        setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
        editorRef.current.focus();
      }
      // Restore the adopted draft's "reply" reference from its own In-Reply-To header
      // (the fidelity-correct store) — find the message it points at in this thread.
      // Cleared when the draft isn't a reply, or its target isn't among loaded messages.
      setReplyTo(findMessageByMid(d.replyToMessageId));
      // Re-list with fresh coordinates — the swapped-out draft now lives at a new
      // IMAP UID (the mirror replaces), so the stale snapshot entry must not linger.
      const fresh = await api.getShelfDrafts(threadId, true);
      setShelfDrafts(fresh);
    } catch {
      pushToast({ kind: "warning", message: t("chat.shelf.swapFailed") });
    }
  }

  // Resolve a Message-ID (as carried in a draft's In-Reply-To) to the loaded message
  // it names — normalized (strip <>, case) like the server's normMid. Reads the ref so
  // it sees the latest messages even from an async draft-restore. Null when the id is
  // absent or not among this thread's loaded messages (then no reply card is shown).
  function findMessageByMid(mid: string | null): MessageDTO | null {
    if (!mid) return null;
    const norm = (s: string) => s.replace(/[<>]/g, "").trim().toLowerCase();
    const target = norm(mid);
    return messagesRef.current.find((m) => m.messageId && norm(m.messageId) === target) ?? null;
  }

  // Explicit "save as draft" (from the long-press Send menu). Mirror the composer to
  // the real IMAP Drafts mailbox, then clear the box — the saved draft re-appears as a
  // card above the composer. On a failed mirror the text is kept (saveAsDraft throws).
  async function saveAsDraft() {
    setSendMenuOpen(false);
    const el = editorRef.current;
    if (!el || !(el.innerText ?? "").trim() || savingDraft) return;
    setSavingDraft(true);
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    try {
      // Carry the reply target (In-Reply-To) into the saved draft so it's preserved in
      // the real mailbox and restored when the draft is reopened (see adoptShelfDraft).
      await api.saveAsDraft(threadId, el.innerHTML, replyTo?.messageId ?? null);
      el.innerHTML = "";
      setComposerEmpty(true);
      setReplyTo(null); // the reply-draft is parked; the fresh composer isn't a reply
      const fresh = await api.getShelfDrafts(threadId, true);
      setShelfDrafts(fresh);
      toastSuccess(t("chat.shelf.saved"));
    } catch {
      pushToast({ kind: "warning", message: t("chat.shelf.saveFailed") });
    } finally {
      setSavingDraft(false);
    }
  }

  // Long-press detection on the Send button: hold ~500ms → open the send menu (only
  // when there's text to save). A normal tap still sends; the ref suppresses the
  // click that follows a hold so a long-press never also fires a send.
  function startSendHold() {
    sendHeldRef.current = false;
    if (sendHoldRef.current) clearTimeout(sendHoldRef.current);
    sendHoldRef.current = setTimeout(() => {
      sendHoldRef.current = null;
      if (composerEmpty || fwd) return; // nothing to save (or a forward is staged)
      sendHeldRef.current = true;
      haptic();
      setSendMenuOpen(true);
    }, 500);
  }
  function endSendHold() {
    if (sendHoldRef.current) {
      clearTimeout(sendHoldRef.current);
      sendHoldRef.current = null;
    }
  }

  // Discard a shelf draft from the real mailbox: the dialog closes and the row goes
  // at once, with a progress toast carrying the delete. The per-thread drafts sheet
  // closes with its last entry (the hint that opens it hides too); a failure re-reads
  // the shelf, putting the draft back.
  function discardShelfDraft(d: ShelfDraftDTO) {
    setConfirmDeleteDraft(null);
    const next = shelfDrafts.filter((x) => !(x.mailbox === d.mailbox && x.uid === d.uid));
    setShelfDrafts(next);
    if (next.length === 0) setThreadDraftsOpen(false);
    const toastId = toastPending(t("delete.working"));
    void api
      .discardShelfDraft(d.mailbox, d.uid)
      .then(() => resolveToast(toastId, "success", t("chat.deletedOne")))
      .catch(() => {
        resolveToast(toastId, "warning", t("chat.shelf.deleteFailed"));
        // Re-read rather than restoring the captured list — the shelf may have
        // moved on while the delete was in flight.
        void api.getShelfDrafts(threadId, true).then(setShelfDrafts).catch(() => {});
      });
  }

  // Pick up a forward staged in another chat and routed here (one-shot, consumed
  // from the store). It surfaces as a chip above the composer until sent/cleared.
  useEffect(() => {
    // Consume at most once per thread — Strict Mode runs this twice in dev, and
    // takePendingForwardFor is destructive (removes on read), so the second run
    // would otherwise read null and wipe the chip. Switching threads (threadId
    // changes) still re-runs and clears/sets correctly.
    if (consumedForwardRef.current === threadId) return;
    consumedForwardRef.current = threadId;
    const p = takePendingForwardFor(threadId);
    setFwd(p);
  }, [threadId]);

  // Pick up a share handed to this chat: attach its files to the composer and
  // seed the text, exactly as if the person had attached them here themselves.
  //
  // It is NOT sent. The composer is where you decide what to say, and a share is
  // rarely a bare file — so the person lands here with everything ready and the
  // ordinary Send in front of them. Backing out instead leaves the share parked
  // (the share screen still holds it) and takes nothing with it: these files live
  // in this component's state, so they leave when it does.
  //
  // Guarded per thread because the store is NOT consumed here — without the ref
  // a re-render would keep re-attaching the same files.
  useEffect(() => {
    if (consumedShareRef.current === threadId) return;
    const sh = shareFor(threadId);
    if (!sh) return;
    const el = editorRef.current;
    // The composer mounts with the rest of the chat; until it is there we have
    // nowhere to put the text, and the effect re-runs when loading settles.
    if (!el) return;
    consumedShareRef.current = threadId;
    sharedSubjectRef.current = sh.target?.subject ?? sh.subject;
    sharedToRef.current = sh.recipient;
    setFiles(sh.files);
    // The share owns the composer on arrival, so a share with no text of its own
    // CLEARS it rather than leaving a stale note from an abandoned "create &
    // enter" forward sitting above the files (a draft chat restores that note on
    // mount, just above).
    el.innerText = sh.body;
    setComposerEmpty(!sh.body);
    // `channelWriting` is a dependency because a channel has no composer until the
    // person asks to write anyway: without it the share was dropped on the floor
    // the moment the destination happened to be a channel, with no way back to it.
  }, [threadId, loading, channelWriting]);

  // A conversation started the ordinary way: the staged recipients become the
  // bar (so "add someone" works on them like anywhere else) and the subject
  // becomes the field above the composer. Marked dirty on purpose — in a chat
  // that does not exist yet there is no cast to fall back to, so the bar IS
  // the audience.
  useEffect(() => {
    if (!isDraft) return;
    const fresh = newConversationFor(contactId);
    if (!fresh) return;
    sharedToRef.current = fresh.to[0] ?? null;
    setDraftSubject(fresh.subject);
    if (fresh.to.length) {
      setRecipients(fresh.to.map((r) => ({ address: r.address, name: r.name })));
      setRecipientsDirty(true);
    }
    // Once, per conversation: the person edits both from here on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDraft, contactId]);

  // Leaving the conversation without sending drops the DESTINATION but keeps the
  // payload, so the share screen can offer it somewhere else — and so the aim does
  // not outlive the visit and re-attach these files the next time this same
  // conversation is opened, long after the share was forgotten.
  //
  // Its OWN effect, keyed on the thread alone. As the pickup's cleanup it also ran
  // on every `loading` flip, which happens DURING the visit (the chat sets it false
  // as it mounts) — so the aim was gone before the send could see it, the send's
  // `clearPendingShare` never fired, and the share was offered all over again as
  // soon as the person stepped back.
  useEffect(() => {
    return () => {
      if (shareFor(threadId)) clearShareTarget();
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
    // CSS.escape: an optimistic id like "pending:uuid" (and real Message-IDs with
    // "<", "@", ".") aren't valid bare selectors — escape so the lookup never throws.
    requestAnimationFrame(() =>
      scrollRef.current
        ?.querySelector(`[data-mid="${CSS.escape(id)}"]`)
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

  // Failed sends that are still sitting in the timeline. Their bubbles carry an
  // inline retry, but once the user scrolls up to read history the failed bubble
  // leaves the viewport — so a sticky footer banner keeps the unsent count visible
  // and one tap jumps back to the (first) failed message. Clears itself the moment a
  // retry settles (sendState flips off "failed").
  const failedSends = useMemo(
    () => messages.filter((m) => m.sendState === "failed"),
    [messages],
  );

  // ── Selection-mode actions (operate on one or more selected messages) ──────
  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(m.id)),
    [messages, selectedIds],
  );

  async function copySelected() {
    if (selectedMessages.length === 0) return;
    try {
      await navigator.clipboard.writeText(buildCopyText(selectedMessages, t));
      setSyncNote(
        selectedMessages.length > 1
          ? t("chat.copiedMany", { count: selectedMessages.length })
          : t("chat.copied"),
      );
    } catch {
      setError(t("chat.copyFailed"));
    }
    exitSelect();
  }

  function replySelected() {
    if (selectedMessages.length === 1) setReplyTo(selectedMessages[0]);
    exitSelect();
  }

  // Toggle stars as a group: if all are already starred, unstar them all;
  // otherwise star the ones that aren't.
  function starSelected() {
    const msgs = selectedMessages;
    if (msgs.length === 0) return;
    const allFlagged = msgs.every((m) => m.flagged);
    for (const m of msgs) {
      if (allFlagged ? m.flagged : !m.flagged) void toggleFlag(m);
    }
    exitSelect();
  }

  // "Delete for me" — drop the selected messages from the timeline optimistically,
  // then move each to the server-side Trash. The dialog closes the moment the user
  // confirms (no staring at a spinning modal while IMAP works): the bubbles are
  // already gone and a progress toast carries the rest. A failure re-pulls to
  // reconverge.
  async function deleteSelected() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    for (const id of ids) deletedIdsRef.current.add(id);
    setMessages((prev) => prev.filter((m) => !selectedIds.has(m.id)));
    // Prune the snapshot too, so reopening the chat doesn't flash them back.
    pruneMessages(accountEmail, threadId, new Set(ids));
    setConfirmDelete(false);
    exitSelect();
    haptic(15);
    const toastId = toastPending(
      ids.length > 1 ? t("delete.workingCount", { count: ids.length }) : t("delete.working"),
    );
    const results = await Promise.allSettled(ids.map((id) => api.deleteMessage(id)));
    if (results.some((r) => r.status === "rejected")) {
      // A failed delete: stop suppressing those ids so a reconverge can show them.
      results.forEach((r, i) => {
        if (r.status === "rejected") deletedIdsRef.current.delete(ids[i]);
      });
      resolveToast(toastId, "error", t("chat.deletePartialFailed"));
      void refresh(false);
    } else {
      resolveToast(
        toastId,
        "success",
        ids.length > 1 ? t("chat.deletedN", { count: ids.length }) : t("chat.deletedOne"),
      );
    }
  }

  // Delete the entire open conversation (this topic, or this whole group): move
  // the user's copies to Trash and purge it, then leave for the chat list. The
  // other side keeps its copy — same honest "delete for me" as a single message.
  // Optimistic: we leave the chat immediately and let a progress toast follow the
  // purge, so the user is back in the app instead of pinned to the modal. A
  // failure surfaces in that toast; the OPFS rows are only dropped once the relay
  // confirms, so the next list read brings the conversation back untouched.
  function deleteThisThread() {
    setConfirmDeleteThread(false);
    dropThread(accountEmail, threadId);
    // Step back up the spine to the contact's topic list when other topics with
    // them remain — that's where the user expects to land, not two levels up at
    // the inbox. dropThread already pruned this topic from the cached list, so
    // its remaining count is the live signal. A group has no topic list of its
    // own (its parent IS the inbox), and a 1:1 whose last topic this was leaves
    // the contact gone — both fall back to /chats. (If the list isn't cached we
    // can't tell, so we keep the safe inbox fallback.)
    const remaining = isGroup ? 0 : (getThreads(accountEmail, contactId)?.threads.length ?? 0);
    router.replace(remaining > 0 ? parentHref : "/chats");
    // Deliberately unawaited by the screen we're leaving — the toast owns the
    // outcome from here (it lives in the global store, above the router).
    const toastId = toastPending(t("delete.working"));
    void api
      .deleteThread(threadId)
      .then(() => {
        resolveToast(toastId, "success", isGroup ? t("delete.doneGroup") : t("delete.doneTopic"));
      })
      .catch((e: unknown) => {
        resolveToast(toastId, "error", e instanceof Error ? e.message : t("delete.failed"));
      });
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

  // Per-message recipient deltas, measured against the conversation's *cumulative*
  // cast (everyone seen so far), not the previous message. Email has no leave/join
  // event — the cast only grows, and each message simply has its own audience. So:
  //  · joined   = a first-ever appearance (re-including someone after a whisper is
  //               NOT a join, which the old previous-message diff got wrong).
  //  · excluded = people already in the conversation who were left off THIS message
  //               — an honest "partial send", replacing the false "X was removed".
  //  · received = who could actually see this message (its To/Cc + sender, less us).
  const castMeta = useMemo(() => {
    const selfLc = accountEmail.toLowerCase();
    const seen = new Set<string>();
    return messages.map((m, i) => {
      const cast = castOf(m, selfLc);
      const joined = i === 0 ? [] : [...cast].filter((a) => !seen.has(a));
      const excluded = [...seen].filter((a) => !cast.has(a));
      for (const a of cast) seen.add(a);
      return { joined, excluded, received: [...cast] };
    });
  }, [messages, accountEmail]);

  // BCC legibility: who on this thread can — and can't — see that you're here.
  //
  // You were Bcc'd if any message you *received* doesn't list you in To/Cc: you
  // got a copy, but the visible recipients have no idea. The danger is one-way and
  // per-person: the moment you reply where someone visible can see it, your address
  // and your presence are revealed to them, forever. So we track exposure by person:
  //  · seenMe   = everyone who already knows you're here — the sender of anything you
  //               received (they addressed you), anyone you've emailed visibly, and
  //               anyone who was on a message where you were visible too.
  //  · hiddenFrom = the visible cast minus seenMe — people a reply would expose you to.
  // Channels/bots are skipped (mailing lists legitimately don't address you by name).
  const hiddenAudience = useMemo(() => {
    const empty = { amHidden: false, hiddenFrom: [] as AddressDTO[] };
    if (contact?.senderType === "channel" || contact?.senderType === "bot") return empty;
    const self = accountEmail.toLowerCase();
    const seenMe = new Set<string>();
    const visible = new Map<string, AddressDTO>();
    let bccd = false;
    const note = (addr: string | null | undefined, name: string | null | undefined) => {
      const a = (addr ?? "").trim().toLowerCase();
      if (a && a !== self && !visible.has(a)) visible.set(a, { address: addr ?? "", name: name ?? null });
    };
    for (const m of messages) {
      if (m.sendState) continue; // optimistic, not yet on the wire
      const recips = [...m.to, ...m.cc];
      const fromLc = (m.fromEmail ?? "").trim().toLowerCase();
      for (const a of recips) note(a.address, a.name);
      if (fromLc) note(m.fromEmail, m.fromName);
      const iAmVisible = recips.some((a) => (a.address ?? "").trim().toLowerCase() === self);
      if (m.direction === "out" || fromLc === self) {
        // You sent it → every visible recipient now knows you're here.
        for (const a of recips) {
          const x = (a.address ?? "").trim().toLowerCase();
          if (x && x !== self) seenMe.add(x);
        }
      } else {
        // Incoming: the sender always knows (they addressed you, even via Bcc).
        if (fromLc) seenMe.add(fromLc);
        if (iAmVisible) {
          for (const a of recips) {
            const x = (a.address ?? "").trim().toLowerCase();
            if (x && x !== self) seenMe.add(x); // co-recipients saw you on this one
          }
        } else if (recips.length > 0) {
          bccd = true; // you got it without being on To/Cc → blind copy
        }
      }
    }
    const hiddenFrom = [...visible.entries()]
      .filter(([a]) => !seenMe.has(a))
      .map(([, a]) => a);
    return { amHidden: bccd && hiddenFrom.length > 0, hiddenFrom };
  }, [messages, contact, accountEmail]);

  // The safe default audience: when you're hidden, a send must NOT silently reach
  // the people who can't see you — it defaults to the sender + whoever already knows
  // you're here. "Join visibly" opts back into the full cast (see joinVisibly).
  const safeDefault = useMemo(() => {
    const cast = thread?.participants ?? [];
    if (!hiddenAudience.amHidden) return cast;
    const hide = new Set(hiddenAudience.hiddenFrom.map((a) => (a.address ?? "").trim().toLowerCase()));
    return cast.filter((p) => !hide.has((p.address ?? "").trim().toLowerCase()));
  }, [thread?.participants, hiddenAudience]);

  // The editable recipient list follows the safe default until the user edits it:
  // reset on thread switch, and re-sync whenever the cast loads/changes while the
  // user hasn't made manual edits (also resets it after a send).
  // Switching conversations leaves the composer the way it was found: plain,
  // and not showing a preview of a message that belonged to another chat.
  useEffect(() => {
    setExpandedOpen(false);
    setPreviewHtml(null);
  }, [threadId]);

  useEffect(() => {
    // A staged new conversation brings its OWN audience, and it is the only
    // one there is: nothing has been sent, so there is no cast to fall back
    // on. This runs after the effect that seeds it (effects fire in source
    // order) and used to wipe it — which is why a group message reached only
    // the first person picked, and was filed here as a private chat with
    // them.
    const fresh = isDraft ? newConversationFor(contactId) : null;
    if (fresh?.to.length) {
      setRecipients(fresh.to.map((r) => ({ address: r.address, name: r.name })));
      setRecipientsDirty(true);
      return;
    }
    setRecipients(safeDefault);
    setRecipientsDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);
  useEffect(() => {
    // A staged conversation's audience is never derived, and this effect must
    // not "re-sync" it to an empty cast.
    //
    // It is not enough that the seeding marks the bar dirty: every effect in
    // the SAME commit still sees the state from before that update, so on
    // mount this one read `recipientsDirty` as false and wrote the empty
    // default straight over the people who had just been staged. The bar
    // stayed dirty — so the full editor showed — with nobody in it, and every
    // send from a brand-new chat or group was refused for having no
    // recipient. The store does not go stale, so the question is asked there.
    if (isDraft && newConversationFor(contactId)) return;
    if (!recipientsDirty) setRecipients(safeDefault);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeDefault, recipientsDirty]);

  // A conversation that does not exist yet keeps itself, without being asked.
  //
  // There is no thread to autosave into — the mailbox has nothing yet — so
  // what is written here is parked as a real draft the moment the person
  // leaves, and the one before it is REPLACED rather than joined (see the
  // `draft` coordinates in pending-new). That is why there is no "save as
  // draft" button anywhere any more: a message you walked away from is kept,
  // the way it is in a conversation that already exists.
  useEffect(() => {
    if (!isDraft) return;
    const key = contactId;
    return () => {
      const snap = draftSnapshotRef.current;
      const fresh = newConversationFor(key);
      // Whoever the bar shows — not whoever was staged on the way in. The bar
      // is the app's own "whisper / loop someone in" affordance and it works
      // in a draft chat too, so a draft parked from the staging alone could be
      // addressed to a person the writer had explicitly REMOVED, carrying what
      // they wrote for somebody else, visible in their mailbox on every
      // device.
      const bar = recipientsRef.current
        .map((r) => ({ address: (r.address ?? "").trim(), name: r.name ?? null }))
        .filter((r) => r.address);
      const to = bar.length ? bar : fresh?.to ?? [];
      // The staging ends with the visit. It is keyed on a placeholder that
      // every anonymous new conversation shares, so leaving it parked meant
      // the NEXT one — a share, a forward, somebody else entirely — inheriting
      // these recipients and sending their mail to the wrong people. What was
      // written is not lost by this: it is in the mailbox, as a draft.
      clearNewConversation(key);
      if (!snap || !fresh || !to.length) return;
      void api
        .saveNewDraft({
          to,
          subject: fresh.subject,
          body: snap.text,
          bodyHtml: buildSendHtml(stripEdgeEmptyBlocks(snap.html)),
          prev: fresh.draft ?? null,
        })
        .then((r) => updateNewConversation(key, { draft: r.at }))
        .catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDraft, contactId]);

  // Don't lose a held send when leaving/switching the chat — flush it
  // silently — and write the draft that was still waiting on its timer.
  useEffect(() => {
    return () => {
      flushDraftSave();
      flushPendingNow(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  // Default text styling chosen in Settings — applied to the live editor.
  function composerStyle(): React.CSSProperties {
    const s: React.CSSProperties = {};
    const ff = fontFamilyFor(prefs.composeFont);
    if (ff) s.fontFamily = ff;
    if (prefs.composeSize) s.fontSize = `${prefs.composeSize}px`;
    if (prefs.composeColor) s.color = prefs.composeColor;
    return s;
  }

  // Drop the empty block elements (<div><br></div> and friends) contentEditable
  // piles up at the edges — on touch, Enter is always a newline, so a habitual
  // return before tapping Send is routine. The text part is trimmed; without
  // this the HTML part still ships those blanks and the recipient sees stray
  // empty lines around the message.
  function stripEdgeEmptyBlocks(html: string): string {
    const root = document.createElement("div");
    root.innerHTML = html;
    const blankish = (s: string | null) => !(s ?? "").replace(/ /g, " ").trim();
    const isEmptyEdge = (n: ChildNode): boolean => {
      if (n.nodeType === Node.TEXT_NODE) return blankish(n.textContent);
      if (!(n instanceof HTMLElement)) return false;
      if (n.tagName === "BR") return true;
      if (n.tagName === "DIV" || n.tagName === "P")
        return !n.querySelector("img") && blankish(n.textContent);
      return false;
    };
    while (root.firstChild && isEmptyEdge(root.firstChild)) root.firstChild.remove();
    while (root.lastChild && isEmptyEdge(root.lastChild)) root.lastChild.remove();
    return root.innerHTML;
  }

  // Carry the default styling into the HTML the recipient receives. The
  // cleaning and the wrapper are shared with every other composer in the app
  // (see composedBodyHtml) — they used to be written twice and had already
  // drifted apart.
  function buildSendHtml(innerHtml: string): string {
    return composedBodyHtml(innerHtml, {
      fontFamily: fontFamilyFor(prefs.composeFont),
      fontSizePx: prefs.composeSize,
      color: prefs.composeColor,
    });
  }

  // Actually send a held message. `silent` (on unmount) sends without touching
  // state — the message still lands and shows up on the next sync.
  function flushPendingNow(silent = false) {
    const payload = pendingPayloadRef.current;
    if (!payload) return;
    // Capture the held bubble's id locally so concurrent flushes (a previous
    // send being flushed as a new one is queued) each settle their own row.
    const tempId = pendingTempIdRef.current;
    pendingPayloadRef.current = null;
    pendingRestoreRef.current = null;
    pendingTempIdRef.current = null;
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (undoTickRef.current) {
      clearInterval(undoTickRef.current);
      undoTickRef.current = null;
    }
    const promise = api.send({ threadId, contactId, ...payload });
    if (silent) {
      // We're unmounting/switching, so there's no bubble to fail in place. Don't
      // swallow a failed send: stash the text back into this thread's draft so the
      // message isn't silently lost — the user finds it waiting in the composer.
      void promise.catch(() => {
        const draftHtml = payload.bodyHtml ?? payload.body;
        // Preserve the failed send's reply target too, so the recovered draft still
        // points at the message it was answering.
        if (draftHtml)
          api.saveDraft(threadId, draftHtml, payload.replyToMessageId ?? null).catch(() => {});
      });
      return;
    }
    setPendingUndo(false);
    setUndoLeft(0);
    setRecipientsDirty(false);
    promise
      .then(({ message }) => settleOptimistic(tempId, message))
      .catch(() => {
        // Surface the failure on the bubble itself (with a retry), not a banner.
        if (tempId) failedPayloadsRef.current.set(tempId, payload);
        failOptimistic(tempId);
      });
  }

  // Cancel a held send and restore the composer to what it was.
  function undoPending() {
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (undoTickRef.current) {
      clearInterval(undoTickRef.current);
      undoTickRef.current = null;
    }
    setUndoLeft(0);
    const restore = pendingRestoreRef.current;
    // Pull the optimistic bubble back out of the timeline.
    const tempId = pendingTempIdRef.current;
    if (tempId) setMessages((prev) => prev.filter((m) => m.id !== tempId));
    pendingPayloadRef.current = null;
    pendingRestoreRef.current = null;
    pendingTempIdRef.current = null;
    setPendingUndo(false);
    if (restore && editorRef.current) {
      editorRef.current.innerHTML = restore.html;
      setComposerEmpty((editorRef.current.innerText ?? "").trim().length === 0);
      setFiles(restore.files);
      setReplyTo(restore.replyTo);
      // Restore the draft into the composer, but don't focus it — tapping "undo"
      // shouldn't pop the on-screen keyboard open. Tap the text to resume editing.
    }
  }

  // Send a staged forward into THIS chat. One email = the optional note (your
  // words) on top + the forwarded block below; an empty note sends just the
  // forward. Routes through api.forward so attribution/mode/attachments are the
  // server's honest forward, not a hand-built copy.
  async function sendForward(noteText: string, noteHtml: string) {
    if (!fwd) return;
    // Block a duplicate forward fired by an impatient second tap during the wait
    // (forwards are slow and show no optimistic bubble). Synchronous, so it holds
    // even before `forwarding` repaints the button.
    if (sendingForwardRef.current) return;
    sendingForwardRef.current = true;
    setForwarding(true);
    try {
      const el = editorRef.current;
      setError(null);
      // Preserve order: flush any held reply send before the forward.
      flushPendingNow();
      const text = noteText;
      const html = noteText ? buildSendHtml(noteHtml) : null;
      const note = text ? { text, html } : undefined;

      // Draft chat ("create & enter"): the conversation doesn't exist yet, so forward
      // to the brand-new address(es) — composeNew creates it server-side — then jump
      // into the real thread it returns (replace, so Back doesn't return to the draft).
      if (isDraft) {
        try {
          const res = await api.forward(fwd.messageIds, { to: fwd.draftTo }, fwd.mode, note);
          if (el) el.innerHTML = "";
          setComposerEmpty(true);
          clearPendingForward();
          clearDraftNote(); // conversation created — the staged note is consumed
          setFwd(null);
          router.replace(`/chats/${res.contactId}/${res.threadId}`);
        } catch (e) {
          setError(e instanceof Error ? e.message : t("chat.forwardFailed"));
        }
        return;
      }

      try {
        await api.forward(fwd.messageIds, { threadId, contactId }, fwd.mode, note);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("chat.forwardFailed"));
        return;
      }
      if (el) el.innerHTML = "";
      setComposerEmpty(true);
      api.deleteDraft(threadId).catch(() => {});
      clearPendingForward();
      setFwd(null);
      // Pull the freshly-forwarded message(s) into the timeline.
      try {
        const res = await api.messages(threadId, true, false);
        mergeIn(res.messages);
      } catch {
        /* the next sync reconciles the new row into OPFS */
      }
      scrollToBottom("smooth");
    } finally {
      sendingForwardRef.current = false;
      setForwarding(false);
    }
  }

  // Create the conversation this message starts, and step into the real thread it
  // returns. The optimistic bubble is already on screen by the time this runs — see
  // the draft branch of `send` for why — so there is nothing to show here, only a
  // route to change or a bubble to fail in place.
  /** True when the conversation was really created; false leaves everything
   *  the message could be recovered from exactly where it is. */
  async function sendDraft(input: ComposeInput, tempId: string): Promise<boolean> {
    try {
      const res = await api.compose(input);
      draftPayloadsRef.current.delete(tempId);
      // Replace, not push: the draft chat is not a place to come back to.
      router.replace(`/chats/${res.contactId}/${res.threadId}`);
      return true;
    } catch {
      // On the bubble itself, with a retry — the same as every other failed send,
      // and not a banner over an empty conversation.
      draftPayloadsRef.current.set(tempId, input);
      failOptimistic(tempId);
      return false;
    } finally {
      sendStagingRef.current = false;
    }
  }

  async function send() {
    const el = editorRef.current;
    if (!el) return;
    // Remember whether the keyboard was actually up when send fired, so we can
    // keep it exactly as it was — see the el.focus() below. (Not a focus check:
    // mobile keeps the composer focused even after the keyboard is dismissed.)
    const keyboardWasOpen = keyboardOpenRef.current;
    const text = (el.innerText ?? "").replace(/ /g, " ").trim();
    const html = stripEdgeEmptyBlocks(el.innerHTML);
    // A staged forward takes over the send: an empty note is valid (forward only).
    if (fwd) {
      await sendForward(text, html);
      return;
    }
    if (!text && files.length === 0) return;
    if (recipientsDirty && recipients.length === 0) {
      setError(t("chat.pickRecipient"));
      setRecipientFlash((n) => n + 1); // draw the eye to the empty recipient bar
      return;
    }
    // Re-entry guard against a same-tick double-fire (the cross-tap case is already
    // covered: editor empties synchronously + React flushes state between events).
    // Released at every exit below so the next message still sends.
    if (sendStagingRef.current) return;
    sendStagingRef.current = true;

    setError(null);
    // A conversation that does not exist yet (a share aimed at a new topic): this
    // send creates it, then steps into the real thread it returns. No optimistic
    // bubble here — there is no timeline to put one in until the thread exists —
    // but the person is already looking at the chat rather than at the screen they
    // pressed send on, which was the whole complaint.
    if (isDraft) {
      // The recipient bar is the source of truth here too. A draft chat still
      // offers "add someone", and whoever it ends up showing is who the mail must
      // go to — reading only the share's recipient turned an added person into a
      // chip that was silently dropped on send.
      const bar = recipientsDirty
        ? recipients
            .map((r) => ({ address: r.address ?? "", name: r.name ?? null }))
            .filter((r) => r.address)
        : [];
      const shared = sharedToRef.current;
      const to = bar.length ? bar : shared ? [{ address: shared.address, name: shared.name }] : [];
      if (!to.length) {
        setError(t("chat.pickRecipient"));
        sendStagingRef.current = false;
        return;
      }
      const input: ComposeInput = {
        to,
        // What the person typed above the composer, or what the share brought.
        subject: draftSubject.trim() || sharedSubjectRef.current || "",
        // Nothing invented when there is nothing to say: files alone are a message,
        // and the relay now accepts an empty text part when they are there. The
        // filenames joined with commas used to be put here to satisfy that guard,
        // and they left in the real mail as if the person had typed them.
        body: text,
        bodyHtml: text ? buildSendHtml(html) : null,
        files: files.length ? files : undefined,
      };
      // The bubble goes up FIRST, with its clock, exactly as in a conversation that
      // already exists — and the composer empties at the same moment.
      //
      // Waiting for the server instead left the message sitting in the composer
      // with the send button still live: with a few files that is several seconds
      // of a screen saying nothing happened, which invites a second tap. There is
      // no undo hold on this one, unlike an ordinary send — the hold exists so a
      // message can be taken back, and there is no conversation to take it out of
      // until this call creates one.
      // Snapshotted BEFORE the editor is emptied: if the send fails, leaving
      // the screen must still park what was written.
      if (text) draftSnapshotRef.current = { text, html };
      const tempId = `pending:${crypto.randomUUID()}`;
      // `text`, not `input.body`: the filename fallback belongs to the mail, not
      // to the bubble, which shows the files as files.
      mergeIn([buildOptimistic(tempId, text, input.bodyHtml ?? null, null, files)]);
      el.innerHTML = "";
      setComposerEmpty(true);
      setFiles([]);
      // Acted on: neither the share nor the staged note may be offered again.
      clearPendingShare();
      if (keyboardWasOpen || finePointer) el.focus();
      // NOTHING durable is thrown away until the message is actually away.
      //
      // The staging, the snapshot, the session note and the draft parked in
      // the real mailbox used to be cleared here, before the await — so a send
      // that failed (offline, a refused relay, the tunnel's timeout) left the
      // text in exactly one place: React state. Back, or Android reclaiming
      // the app, and it was gone from the composer, the session, the staging
      // AND the mailbox. The ordinary send path has always done the opposite;
      // so does ComposeSheet, which discards its draft only after compose
      // resolves.
      const sent = await sendDraft(input, tempId);
      if (!sent) return; // the bubble carries a retry; everything else stays put
      // Away. The copy parked in Drafts while it was half-written is no longer
      // a draft of anything — left behind it is an unsent twin of the message
      // that just went.
      const parked = newConversationFor(contactId)?.draft ?? null;
      if (parked) api.discardShelfDraft(parked.mailbox, parked.uid).catch(() => {});
      clearNewConversation();
      draftSnapshotRef.current = null;
      clearDraftNote();
      return;
    }

    // Hold the send briefly so it can be undone (Gmail-style). If a previous
    // send is still in its undo window, flush it first so nothing is lost.
    flushPendingNow();
    // Carry the default text styling into the HTML so the recipient sees the
    // same. Nothing is appended: a signature is added by hand, in the expanded
    // composer, where it can be seen before it goes.
    // Empty when only files are being sent — see the compose branch above.
    const sendBody = text;
    const sendHtml = text ? buildSendHtml(html) : null;
    pendingPayloadRef.current = {
      body: sendBody,
      bodyHtml: sendHtml,
      replyToMessageId: replyTo?.messageId ?? null,
      // The recipient bar is the source of truth for who this message goes to —
      // always send to exactly who it shows. The old not-dirty path let the
      // server compute reply-all, which mirrors the LAST message: after a
      // whisper, resetting the bar to the full cast still secretly kept
      // excluding people (visually reset, practically not). Empty (thread still
      // loading) falls back to the server's computed set.
      toOverride: recipients.length
        ? recipients.map((r) => ({ address: r.address ?? "", name: r.name ?? null }))
        : undefined,
      includeHistory,
      fromAddress: fromAddress !== accountEmail ? fromAddress : undefined,
      files: files.length ? files : undefined,
    };
    pendingRestoreRef.current = { html, files: [...files], replyTo };
    // Show the message in the timeline immediately (optimistic), with a "sending"
    // clock until the server confirms — undo/flush/error all track it by this id.
    const tempId = `pending:${crypto.randomUUID()}`;
    pendingTempIdRef.current = tempId;
    // The share that put these files here has been acted on — it must not be
    // offered again, nor re-attach itself on a later visit. Asked of our OWN ref,
    // not of the store: the aim is cleared when this conversation is left, and
    // nothing says the store still points here by the time send runs.
    if (consumedShareRef.current === threadId) clearPendingShare();
    // `text`, not `sendBody`: the filename fallback belongs to the mail, not to the
    // bubble, which shows the files as files.
    mergeIn([buildOptimistic(tempId, text, sendHtml, replyTo, files)]);
    el.innerHTML = "";
    // Stay neutral toward the on-screen keyboard: only put the caret back in the
    // (now-empty) box if the keyboard was already up, so a tap-to-send never POPS
    // it open when it was closed — and never dismisses it when it was open. With
    // a mouse there's no keyboard to worry about: always restore the caret so the
    // user can type the next message straight away (covers sends fired from the
    // long-press menu, where keepKeyboardNeutral can't hold the focus).
    if (keyboardWasOpen || finePointer) el.focus();
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    api.deleteDraft(threadId).catch(() => {});
    setComposerEmpty(true);
    setFiles([]);
    setReplyTo(null);
    // You just sent — always ride the timeline down to your new bubble.
    scrollToBottom("smooth");
    // Hold for the configured undo window, or send immediately when undo-send is off.
    const undoMs = prefs.undoSend ? prefs.undoSendSeconds * 1000 : 0;
    if (undoMs <= 0) {
      flushPendingNow();
      sendStagingRef.current = false;
      return;
    }
    setPendingUndo(true);
    setUndoLeft(prefs.undoSendSeconds);
    undoTickRef.current = setInterval(() => {
      setUndoLeft((n) => (n > 1 ? n - 1 : 0));
    }, 1000);
    pendingTimerRef.current = setTimeout(() => flushPendingNow(), undoMs);
    sendStagingRef.current = false;
  }

  function pickFiles(list: FileList | null) {
    const chosen = Array.from(list ?? []);
    if (!chosen.length) return;
    // Enforce the server's ~18MB cap up front, so a huge file isn't "attached",
    // uploaded in full, and only then rejected with a 413 — wasting mobile data.
    let running = files.reduce((sum, f) => sum + f.size, 0);
    const accepted: File[] = [];
    const rejected: File[] = [];
    // Skip (don't break on) anything that won't fit, so a single huge file in the
    // middle of a multi-pick doesn't silently drop the smaller files after it.
    for (const f of chosen) {
      if (running + f.size > MAX_ATTACH_BYTES) {
        rejected.push(f);
        continue;
      }
      running += f.size;
      accepted.push(f);
    }
    if (accepted.length) setFiles((prev) => [...prev, ...accepted]);
    // Name the rejected file(s) and their size — a bare "over 18MB" left the user
    // guessing which file (and by how much) to drop. The accepted ones stay attached.
    if (rejected.length === 1)
      setError(
        t("chats.attachTooLargeOne", {
          name: rejected[0].name,
          size: formatBytes(rejected[0].size),
          max: MAX_ATTACH_LABEL,
        }),
      );
    else if (rejected.length > 1)
      setError(t("chats.attachTooLargeMany", { count: rejected.length, max: MAX_ATTACH_LABEL }));
  }

  // Autosave the composer to a per-thread draft (debounced). A draft chat ("create &
  // enter") has no real thread, so its note autosaves to sessionStorage instead of the
  // OPFS drafts table — surviving navigate-away / reload until the conversation exists.
  /**
   * Write the composer's draft NOW, from a snapshot taken while it was still
   * mounted.
   *
   * The debounced save reads `editorRef.current`, and React detaches refs
   * before it runs effect cleanups — so the 800ms timer that was still
   * pending when the person left found null and quietly did nothing. Typing a
   * line and pressing Back inside that window, which is the rhythm of a short
   * message, lost it with no trace.
   */
  function flushDraftSave() {
    if (!draftTimerRef.current) return;
    clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    if (isDraft) return; // the draft chat parks itself, from its own snapshot
    const snap = composerSnapshotRef.current;
    const tid = threadIdRef.current;
    if (!tid) return;
    if (snap && snap.text) api.saveDraft(tid, snap.html, snap.replyTo).catch(() => {});
    else api.deleteDraft(tid).catch(() => {});
  }

  function scheduleDraftSave() {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      const el = editorRef.current;
      if (!el) return;
      if (isDraft) {
        const text = (el.innerText ?? "").replace(/ /g, " ").trim();
        saveDraftNote(text ? el.innerHTML : "");
        draftSnapshotRef.current = text ? { text, html: el.innerHTML } : null;
        return;
      }
      // A failed save means typed-but-unsaved work could vanish on navigate/reload.
      // Warn (deduped, auto-dismiss) so the user can copy their text out; a later
      // keystroke reschedules and a success silently clears the worry.
      if ((el.innerText ?? "").trim())
        // Persist the reply target alongside the text so the "reply" reference survives
        // navigate-away / reload (local convenience — see the drafts migration note).
        api.saveDraft(threadId, el.innerHTML, replyTo?.messageId ?? null).catch(() =>
          pushToast({ kind: "warning", message: t("chat.draftSaveFailed") }),
        );
      else api.deleteDraft(threadId).catch(() => {});
    }, 800);
  }

  // Star/unstar a message — optimistic, reverting on failure.
  async function toggleFlag(m: MessageDTO) {
    const next = !m.flagged;
    const tid = threadId;
    mergeIn([{ ...m, flagged: next }]);
    try {
      const { message } = await api.setFlag(m.id, next);
      if (threadIdRef.current === tid) mergeIn([message]);
    } catch {
      if (threadIdRef.current === tid) mergeIn([{ ...m, flagged: m.flagged }]);
    }
  }

  // RSVP to a meeting invite — optimistic, reverting on failure.
  async function respondRsvp(m: MessageDTO, status: "accepted" | "declined" | "tentative") {
    const prev = m.rsvpStatus;
    const tid = threadId;
    mergeIn([{ ...m, rsvpStatus: status.toUpperCase() }]);
    try {
      const res = await api.rsvp(m.id, status);
      if (threadIdRef.current === tid) mergeIn([{ ...m, rsvpStatus: res.status }]);
    } catch (e) {
      if (threadIdRef.current !== tid) return;
      mergeIn([{ ...m, rsvpStatus: prev }]);
      setError(e instanceof Error ? e.message : t("chat.rsvpFailed"));
    }
  }

  const participants = thread?.participants ?? [];
  // Silent members of this conversation (🟡 local layer): people auto-Bcc'd on
  // every message you send here. They never enter `participants` (the visible
  // cast) and receive only YOUR messages — see addSilentMember / send.ts.
  const silentMembers = thread?.silentBcc ?? [];
  // Saved Messages (chat with yourself): the 1:1 counterparty is your own address.
  // Render it under the "Saved Messages" identity and drop every "other party" UI
  // (hidden-audience status, recipient editor) — there is no one else here.
  const isSelf =
    !isGroup &&
    !!contact &&
    contact.email.trim().toLowerCase() === accountEmail.trim().toLowerCase();

  // Recipient-editing state: who's new (looped in), who was dropped (whisper to a
  // subset), and whether the next send overrides the cast. (A reply quotes the parent
  // regardless now — see includeHistory — so "new" no longer gates the history.)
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
  // Quote-on-every-reply — the real-email default. An outgoing reply carries a quote
  // of the message it answers, exactly like Gmail/Outlook (send.ts only quotes when
  // there IS a parent, so a brand-new conversation stays clean; the display collapses
  // the quote behind a card/toggle so the chat still reads cleanly). Saved Messages
  // (talking to yourself) never quotes; the composer's quote toggle (quoteOn) opts out.
  const includeHistory = quoteOn && !isSelf;
  const isWhisper = recipientsDirty && removedSome && !addedNew && recipients.length > 0;

  // Exposure read against the current recipient bar: of the people who can't see
  // you (hiddenFrom), how many are about to receive this send and thus learn you're
  // here? Zero → you stay hidden; >0 → this reveals you to them.
  const hiddenFromAddrs = useMemo(
    () => new Set(hiddenAudience.hiddenFrom.map((a) => (a.address ?? "").trim().toLowerCase())),
    [hiddenAudience],
  );
  const exposingCount = recipients.filter((r) =>
    hiddenFromAddrs.has((r.address ?? "").trim().toLowerCase()),
  ).length;
  const willExpose = hiddenAudience.amHidden && exposingCount > 0;

  function removeRecipient(addr: string) {
    setRecipients((prev) => prev.filter((r) => (r.address ?? "") !== addr));
    setRecipientsDirty(true);
  }
  function addRecipient() {
    setAddOpen(true);
  }
  // Fold a picked contact / typed address into the cast for the next send.
  function commitRecipient(address: string, name: string | null) {
    const email = address.trim().toLowerCase();
    if (!email) return;
    setRecipients((prev) =>
      prev.some((r) => (r.address ?? "").toLowerCase() === email)
        ? prev
        : [...prev, { address: email, name }],
    );
    setRecipientsDirty(true);
    setAddOpen(false);
  }
  function resetRecipients() {
    setRecipients(safeDefault);
    setRecipientsDirty(false);
  }
  // Step out of the shadows: add everyone who can't see you back into the audience,
  // so the next send reveals you to the whole visible cast. One-way by nature.
  function joinVisibly() {
    setRecipients(participants);
    setRecipientsDirty(true);
  }
  // Stay invisible: drop back to the sender + whoever already knows you're here.
  function stayHidden() {
    setRecipients(safeDefault);
    setRecipientsDirty(false);
  }

  // A local alias (custom_name) wins the headline; the real subject / contact
  // name stays the ground truth (shown in the subtitle and revealed by the
  // tooltip), and is what any outgoing mail still uses.
  const groupSubject = thread?.subject?.trim() || t("chat.groupChat");
  // Inside a 1:1 topic the headline is the TOPIC's subject; the contact (alias
  // preferred) drops to the gray subtitle below. Groups keep their group name,
  // Saved Messages its own identity.
  const topicSubject = thread?.subject?.trim() || t("common.noSubject");
  const headerTitle = isGroup
    ? thread?.customName?.trim() || groupSubject
    : isSelf
      ? // Saved Messages: the note's own subject is the headline (like a normal
        // topic) — "הודעות שמורות" drops to the subtitle as the ambient context.
        topicSubject
      : contact
        ? topicSubject
        : t("chat.loading");
  // The topic subject is plain text; the contact identity (with the address-
  // revealing tooltip) now lives in the subtitle — see headerSubtitleNode.
  const headerTitleNode = headerTitle;

  // The whole conversation as one .mbox — the format a mailbox export comes in,
  // and what every importer reads. Built from the raw messages IMAP holds, so a
  // thread that spans the Inbox and Sent comes out whole. Messages that have
  // since been deleted from the mailbox are simply not in it, and the toast says
  // how many made it rather than claiming a complete export.
  const exportThread = async () => {
    const id = toastPending(t("chat.exporting"));
    try {
      const { saved, exported, total } = await saveMbox(messages, headerTitle);
      if (!saved) {
        resolveToast(id, "warning", t("chat.exportFailed"));
      } else if (exported < total) {
        resolveToast(id, "success", t("chat.exportedSome", { n: String(exported), total: String(total) }));
      } else {
        resolveToast(id, "success", t("chat.exported", { n: String(exported) }));
      }
    } catch {
      resolveToast(id, "warning", t("chat.exportFailed"));
    }
  };
  const headerSubtitle = refreshing
    ? t("chat.checkingNew")
    : fetchingBodies
      ? t("chat.loadingContent")
      : isSelf
        ? t("savedMessages.title")
        : // While you're a blind copy, the ambient line is the safety status — it
        // outranks the contact line so you never forget you're invisible here.
        hiddenAudience.amHidden
        ? t("chat.hiddenStatus", { count: hiddenAudience.hiddenFrom.length })
        : isGroup
          ? thread?.customName?.trim()
            ? groupSubject
            : participantSummary(participants, t)
          : contact
            ? contact.customName || contact.name
            : "";
  // For a 1:1 topic the subtitle is the contact (alias preferred). Wrap it in the
  // tooltip that reveals the real name + full address, the way the title used to.
  const showContactSubtitle =
    !isGroup && !isSelf && !refreshing && !fetchingBodies && !hiddenAudience.amHidden;
  const headerSubtitleNode =
    showContactSubtitle && contact ? (
      <ContactTooltip email={contact.email} name={contact.name} senderType={contact.senderType}>
        {contact.customName || contact.name}
      </ContactTooltip>
    ) : (
      headerSubtitle
    );

  // Roll the optimistic thread change back to its prior value (state + snapshot)
  // and tell the user it didn't stick — so a failed write never silently lies,
  // then gets quietly reverted by a later sync.
  function revertThread(prev: ThreadDTO | null) {
    setThread(prev);
    if (prev) saveMessages(accountEmail, threadId, prev, contact, messages);
    setError(t("chat.saveFailed"));
  }

  // Persist + optimistically reflect a conversation/group alias (local-only;
  // the email subject is untouched).
  function renameThread(name: string | null) {
    const prev = thread;
    setThread((p) => {
      const next = p ? { ...p, customName: name } : p;
      if (next) saveMessages(accountEmail, threadId, next, contact, messages);
      return next;
    });
    api.threadState(threadId, { customName: name }).catch(() => revertThread(prev));
  }
  // Local-only mute (silence notifications) / archive (hide from the list) for the
  // group — optimistic, persisted to the 🟡 thread_state. Nothing is signalled out.
  function muteThread(value: boolean) {
    const prev = thread;
    setThread((p) => {
      const next = p ? { ...p, muted: value } : p;
      if (next) saveMessages(accountEmail, threadId, next, contact, messages);
      return next;
    });
    api.threadState(threadId, { muted: value }).catch(() => revertThread(prev));
  }
  function archiveThread(value: boolean) {
    const prev = thread;
    setThread((p) => {
      // Archive is a real Inbox move, so reflect inInbox too (the source of truth).
      const next = p ? { ...p, archived: value, inInbox: !value } : p;
      if (next) saveMessages(accountEmail, threadId, next, contact, messages);
      return next;
    });
    api.threadState(threadId, { archived: value }).catch(() => revertThread(prev));
  }
  // Mark this topic/group read (true) or unread (false). Unread leaves one
  // reminder dot — the real \Seen flag flips on the server. Opening the chat
  // re-reads it (openThread), exactly like WhatsApp's mark-as-unread.
  function setThreadRead(value: boolean) {
    const prev = thread;
    setThread((p) => {
      const next = p ? { ...p, unreadCount: value ? 0 : 1 } : p;
      if (next) saveMessages(accountEmail, threadId, next, contact, messages);
      return next;
    });
    api
      .threadState(threadId, { seen: value })
      // Marking read clears the badge (visible enough); marking UNREAD is subtle —
      // a tiny dot — so confirm it with a toast.
      .then(() => {
        if (!value) toastSuccess(t("chat.markedUnread"));
      })
      .catch(() => revertThread(prev));
  }
  // Silent members: people auto-Bcc'd on every message you send here. Optimistic
  // + persisted to the 🟡 thread_state; the very next send rides them along as
  // Bcc. They never enter the visible cast, and a silent member who's also a
  // visible recipient would be double-sent — so adds guard against that.
  function setSilentMembers(next: AddressDTO[]) {
    const prev = thread;
    setThread((p) => {
      const n = p ? { ...p, silentBcc: next } : p;
      if (n) saveMessages(accountEmail, threadId, n, contact, messages);
      return n;
    });
    api
      .threadState(threadId, {
        silentBcc: next.map((a) => ({ address: a.address ?? "", name: a.name ?? null })),
      })
      .catch(() => revertThread(prev));
  }
  function addSilentMember(address: string, name: string | null) {
    const a = address.trim().toLowerCase();
    if (!a || a === accountEmail.trim().toLowerCase()) return;
    if (silentMembers.some((m) => (m.address ?? "").toLowerCase() === a)) return;
    if (participants.some((p) => (p.address ?? "").toLowerCase() === a)) return;
    setSilentMembers([...silentMembers, { address, name }]);
  }
  function removeSilentMember(address: string) {
    const a = address.trim().toLowerCase();
    setSilentMembers(silentMembers.filter((m) => (m.address ?? "").toLowerCase() !== a));
  }
  // Same, for the 1:1 contact's alias.
  function renameContactAlias(name: string | null) {
    if (!contact) return;
    const prev = contact;
    const next = { ...contact, customName: name };
    setContact(next);
    if (thread) saveMessages(accountEmail, threadId, thread, next, messages);
    api.contactState(contact.id, { customName: name }).catch(() => {
      setContact(prev);
      if (thread) saveMessages(accountEmail, threadId, thread, prev, messages);
      setError(t("chat.saveFailed"));
    });
  }

  // ── Channel footer ─────────────────────────────────────────────────────────
  // A channel is a subscription, so the footer offers what you'd expect of one:
  // silence it, or leave. "Leave" is the real List-Unsubscribe — see
  // unsubscribeLocalFirst for the one-click → mailto → link ladder.
  const isChannel =
    !isDraft && !isGroup && contact?.senderType === "channel" && contact.canUnsubscribe;

  function toggleChannelMute() {
    if (!contact) return;
    const prev = contact;
    const next = { ...contact, muted: !contact.muted };
    setContact(next);
    api.contactState(contact.id, { muted: next.muted }).catch(() => {
      setContact(prev);
      setError(t("chat.saveFailed"));
    });
  }

  async function leaveChannel() {
    if (!contact) return;
    setLeaving(true);
    setError(null);
    try {
      const res = await api.unsubscribe(contact.id);
      if (res.method === "http" && res.url) {
        // Only a link: the sender wants a human on their page, so say so plainly
        // rather than pretending the request is done.
        //
        // AWAITED, and the answer is "did a browser appear" — not "did we ask".
        // See external-links.ts: the shell has several ways to open nothing,
        // including Android refusing a background activity start if the user
        // left the app while api.unsubscribe was in flight.
        const opened = await openExternal(res.url);
        setLeaveConfirm(false);
        if (opened) {
          // Info, not an error — nothing went wrong, the sender simply insists
          // on a page. (The red in-chat bar would read as a failure.)
          pushToast({ kind: "info", message: t("chat.channel.opened") });
        } else {
          // NOT chat.channel.failed: no unsubscribe request was ever made. The
          // sender offers only a page, and opening it is what failed.
          setError(t("chat.channel.openFailed"));
        }
        return;
      }
      // Sent for real (POST or mail). Record it locally so the footer can say
      // WHEN we asked — never that the sender has actually stopped.
      setContact({ ...contact, unsubscribedAt: Date.now() });
      setLeaveConfirm(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("chat.channel.failed"));
      setLeaveConfirm(false);
    } finally {
      setLeaving(false);
    }
  }

  return (
    <div
      ref={screenRef}
      className={`app-screen chat-wallpaper relative flex flex-col ${paneMode ? "pane-fill" : "mx-auto max-w-2xl"}`}
      style={{ backgroundColor: "var(--chat-bg)" }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          pickFiles(e.dataTransfer.files);
        }
        setDragOver(false);
      }}
    >
      {/* Drag-to-attach overlay (desktop). */}
      {dragOver && (
        <div
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center"
          style={{ background: "color-mix(in srgb, var(--accent) 12%, transparent)" }}
        >
          <div
            className="rounded-2xl border-2 border-dashed px-6 py-4 text-sm font-semibold shadow-lg"
            style={{ borderColor: "var(--accent)", color: "var(--accent)", background: "var(--chat-panel)" }}
          >
            {t("chat.dropToAttach")}
          </div>
        </div>
      )}
      {selectionMode ? (
        <SelectionBar
          count={selectedIds.size}
          canReply={selectedIds.size === 1}
          onCancel={exitSelect}
          onCopy={() => void copySelected()}
          onReply={replySelected}
          onStar={starSelected}
          onForward={() => {
            setForwardAsReply(false);
            setForwardOpen(true);
          }}
          onDelete={() => setConfirmDelete(true)}
        />
      ) : (
      <Header
        back
        backHref={parentHref}
        start={
          isGroup ? (
            <GroupAvatar />
          ) : isSelf ? (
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
        title={headerTitleNode}
        subtitle={headerSubtitleNode}
        // Tapping the header opens the conversation details — a group's full
        // profile (roster + per-member messaging) or a 1:1's lighter details
        // sheet. The contact name in the subtitle keeps its own tap (the address
        // tooltip), which stops propagation so it doesn't also open details.
        onTitleClick={() => setShowDetails(true)}
        actions={
          <>
            <button
              onClick={() => void refresh(true)}
              disabled={refreshing}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10 disabled:opacity-60"
              aria-label={t("chat.checkNew")}
              title={t("chat.checkNew")}
            >
              <RefreshCw className={`h-5 w-5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setMenuOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label={t("chats.chatActions")}
              title={t("chats.chatActions")}
            >
              <MoreVertical className="h-5 w-5" />
            </button>
          </>
        }
      />
      )}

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
            placeholder={t("chat.search")}
            className="h-8 flex-1 bg-transparent text-sm outline-none"
          />
          <span className="shrink-0 text-xs tabular-nums" style={{ color: "var(--muted)" }}>
            {matches.length ? `${matchIdx + 1}/${matches.length}` : chatQuery ? "0" : ""}
          </span>
          <button
            onClick={() => gotoMatch(-1)}
            disabled={!matches.length}
            aria-label={t("chat.matchPrev")}
            className="disabled:opacity-40"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            onClick={() => gotoMatch(1)}
            disabled={!matches.length}
            aria-label={t("chat.matchNext")}
            className="disabled:opacity-40"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            onClick={() => {
              setSearchOpen(false);
              setChatQuery("");
            }}
            aria-label={t("chat.closeSearch")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {/* No-match note: a bare "0" in the counter is easy to miss, so say it plainly
          — otherwise the unchanged message list reads as "search didn't run". */}
      {searchOpen && chatQuery.trim() && matches.length === 0 && (
        <div
          className="px-3 py-1.5 text-center text-xs"
          style={{ background: "var(--chat-header)", color: "var(--muted)" }}
          aria-live="polite"
        >
          {t("chat.noMatches")}
        </div>
      )}

      {attachMenuOpen && (
        <BottomSheet onClose={() => setAttachMenuOpen(false)} title={t("chat.attach.title")}>
          <SheetRow
            icon={<ImageIcon className="h-5 w-5" />}
            label={t("chat.attach.gallery")}
            onClick={() => {
              setAttachMenuOpen(false);
              galleryInputRef.current?.click();
            }}
          />
          <SheetRow
            icon={<Camera className="h-5 w-5" />}
            label={t("chat.attach.camera")}
            onClick={() => {
              setAttachMenuOpen(false);
              cameraInputRef.current?.click();
            }}
          />
          <SheetRow
            icon={<FolderOpen className="h-5 w-5" />}
            label={t("chat.attach.files")}
            onClick={() => {
              setAttachMenuOpen(false);
              fileInputRef.current?.click();
            }}
          />
        </BottomSheet>
      )}

      {/* This conversation's OTHER unsent drafts — opened from the one-line hint above
          the composer (kept OFF the composer so it never crowds). Tap one to load it
          into the composer for editing; trash to discard it from the real mailbox. */}
      {threadDraftsOpen && (
        <BottomSheet onClose={() => setThreadDraftsOpen(false)} title={t("chat.threadDrafts.title")}>
          {shelfDrafts.map((d) => (
            <div key={`${d.mailbox}:${d.uid}`} className="flex items-stretch">
              <div className="min-w-0 flex-1">
                <SheetRow
                  icon={<PenLine className="h-5 w-5" />}
                  label={
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate" dir="auto">
                        {d.preview || t("chats.draftLabel")}
                      </span>
                      <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                        {formatListStamp(d.date)}
                      </span>
                    </span>
                  }
                  onClick={() => void adoptShelfDraft(d)}
                />
              </div>
              <button
                type="button"
                onClick={() => setConfirmDeleteDraft(d)}
                aria-label={t("chat.delete")}
                className="flex w-12 shrink-0 items-center justify-center"
                style={{ color: "var(--muted)" }}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </BottomSheet>
      )}

      {/* Discard a shelf draft — destroys unsent text from the real mailbox, so confirm. */}
      {confirmDeleteDraft && (
        <ConfirmDialog
          title={t("chat.shelf.deleteTitle")}
          body={t("chat.shelf.deleteBody")}
          confirmLabel={t("chat.delete")}
          onConfirm={() => discardShelfDraft(confirmDeleteDraft)}
          onCancel={() => setConfirmDeleteDraft(null)}
        />
      )}

      {showDetails &&
        (isGroup ? (
          // Groups get the full profile (roster + per-member messaging); a 1:1 keeps
          // the lighter details sheet.
          <GroupProfileSheet
            threadId={threadId}
            subject={thread?.subject ?? null}
            customName={thread?.customName ?? null}
            participants={participants}
            accountEmail={accountEmail}
            hiddenFrom={hiddenAudience.amHidden ? hiddenAudience.hiddenFrom : undefined}
            muted={thread?.muted ?? false}
            archived={thread ? !thread.inInbox : false}
            onClose={() => setShowDetails(false)}
            onRename={renameThread}
            onMute={muteThread}
            onArchive={archiveThread}
            onDelete={() => {
              setShowDetails(false);
              setConfirmDeleteThread(true);
            }}
          />
        ) : (
          <DetailsOverlay
            subject={thread?.subject ?? null}
            isGroup={isGroup}
            participants={participants}
            lastMessage={messages[messages.length - 1] ?? null}
            accountEmail={accountEmail}
            contact={contact}
            onRename={renameContactAlias}
            onDelete={() => {
              setShowDetails(false);
              setConfirmDeleteThread(true);
            }}
            onClose={() => setShowDetails(false)}
          />
        ))}

      {/* Header overflow (⋮): details, search, rename, group mute/archive, and the
          honest "delete for me" of the whole conversation. */}
      {menuOpen && (
        <BottomSheet onClose={() => setMenuOpen(false)} title={headerTitle}>
          <SheetRow
            icon={<Info className="h-5 w-5" />}
            label={t("chat.details")}
            onClick={() => {
              setMenuOpen(false);
              setShowDetails(true);
            }}
          />
          <SheetRow
            icon={<FileDown className="h-5 w-5" />}
            label={t("chat.exportThread")}
            onClick={() => {
              setMenuOpen(false);
              void exportThread();
            }}
          />
          <SheetRow
            icon={<Search className="h-5 w-5" />}
            label={t("chat.search")}
            onClick={() => {
              setMenuOpen(false);
              setSearchOpen(true);
              setChatQuery("");
            }}
          />
          {!isSelf && (
            <SheetRow
              icon={<EyeOff className="h-5 w-5" />}
              label={
                silentMembers.length > 0
                  ? t("chat.silent.manage", { count: silentMembers.length })
                  : t("chat.silent.add")
              }
              onClick={() => {
                setMenuOpen(false);
                if (silentMembers.length > 0) setManageSilentOpen(true);
                else setAddSilentOpen(true);
              }}
            />
          )}
          {(isGroup || contact) && (
            <SheetRow
              icon={<Pencil className="h-5 w-5" />}
              label={t("rename.contactAction")}
              onClick={() => {
                setMenuOpen(false);
                setMenuRenaming(true);
              }}
            />
          )}
          <SheetRow
            icon={
              (thread?.unreadCount ?? 0) > 0 ? (
                <MailOpen className="h-5 w-5" />
              ) : (
                <Mail className="h-5 w-5" />
              )
            }
            label={
              (thread?.unreadCount ?? 0) > 0
                ? t("chats.menu.markRead")
                : t("chats.menu.markUnread")
            }
            onClick={() => {
              setMenuOpen(false);
              setThreadRead((thread?.unreadCount ?? 0) > 0);
            }}
          />
          {isGroup && (
            <>
              <SheetRow
                icon={thread?.muted ? <Bell className="h-5 w-5" /> : <BellOff className="h-5 w-5" />}
                label={thread?.muted ? t("chats.menu.unmute") : t("chats.menu.mute")}
                onClick={() => {
                  setMenuOpen(false);
                  muteThread(!thread?.muted);
                }}
              />
              <SheetRow
                icon={thread?.inInbox ? <Archive className="h-5 w-5" /> : <ArchiveRestore className="h-5 w-5" />}
                label={thread?.inInbox ? t("chats.menu.archive") : t("chats.menu.unarchive")}
                onClick={() => {
                  setMenuOpen(false);
                  archiveThread(!!thread?.inInbox);
                }}
              />
            </>
          )}
          <SheetRow
            icon={<Trash2 className="h-5 w-5" />}
            label={isGroup ? t("chats.menu.deleteGroup") : t("chats.menu.deleteTopic")}
            danger
            onClick={() => {
              setMenuOpen(false);
              setConfirmDeleteThread(true);
            }}
          />
        </BottomSheet>
      )}

      {menuRenaming &&
        (isGroup ? (
          <RenameSheet
            title={t("rename.groupTitle")}
            original={groupSubject}
            current={thread?.customName ?? null}
            onSave={renameThread}
            onClose={() => setMenuRenaming(false)}
          />
        ) : contact ? (
          <RenameSheet
            title={t("rename.contactTitle")}
            original={contact.name}
            current={contact.customName}
            onSave={renameContactAlias}
            onClose={() => setMenuRenaming(false)}
          />
        ) : null)}

      {confirmDeleteThread && (
        <ConfirmDialog
          title={isGroup ? t("delete.groupTitle") : t("delete.topicTitle")}
          body={isGroup ? t("delete.groupBody") : t("delete.topicBody")}
          confirmLabel={t("delete.cta")}
          onConfirm={deleteThisThread}
          onCancel={() => setConfirmDeleteThread(false)}
        />
      )}

      {confirmDelete && (
        <DeleteConfirm
          count={selectedIds.size}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void deleteSelected()}
        />
      )}

      {forwardOpen && (
        <ForwardSheet
          asReply={forwardAsReply}
          messageIds={[...selectedIds]}
          preview={(() => {
            const first = messages.find((m) => selectedIds.has(m.id));
            return {
              sourceName: first?.fromName?.trim() || first?.fromEmail || null,
              snippet:
                first?.snippet || first?.bodyText?.slice(0, 80) || first?.subject || null,
            };
          })()}
          onClose={() => setForwardOpen(false)}
          onDone={(dest) => {
            setForwardOpen(false);
            exitSelect();
            // Open the target conversation. Back there steps UP to the target's
            // own parent (its contact's topics, or the inbox for a group) — the
            // deterministic spine, not back to this source chat.
            router.push(`/chats/${dest.contactId}/${dest.threadId}`);
          }}
        />
      )}

      {addOpen && (
        <AddRecipientSheet
          accountEmail={accountEmail}
          existing={[...recipients, ...silentMembers]}
          onClose={() => setAddOpen(false)}
          onPick={commitRecipient}
          // The visible/silent choice lives right here, where you add someone to
          // the conversation: "visible" loops them into the next send (To);
          // "silent" makes them a persistent invisible Bcc member.
          onPickSilent={(address, name) => {
            addSilentMember(address, name);
            setAddOpen(false);
          }}
        />
      )}

      {/* Add a silent member — reuses the recipient picker, but with honest copy:
          they get only your messages, and a reply of theirs could expose them.
          The picker hides the visible cast + anyone already silent. */}
      {addSilentOpen && (
        <AddRecipientSheet
          accountEmail={accountEmail}
          existing={[...participants, ...silentMembers]}
          title={t("chat.silent.addTitle")}
          hint={t("chat.silent.addHint")}
          note={t("chat.silent.warning")}
          onClose={() => setAddSilentOpen(false)}
          onPick={(address, name) => {
            addSilentMember(address, name);
            setAddSilentOpen(false);
          }}
        />
      )}

      {manageSilentOpen && (
        <SilentMembersSheet
          members={silentMembers}
          onAdd={() => {
            setManageSilentOpen(false);
            setAddSilentOpen(true);
          }}
          onRemove={removeSilentMember}
          onClose={() => setManageSilentOpen(false)}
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

      {/* Persistent reminder that this conversation has invisible readers — tap to
          review / remove them. Kept honest: "they get only your messages". */}
      {!isSelf && silentMembers.length > 0 && (
        <button
          onClick={() => setManageSilentOpen(true)}
          className="flex items-center justify-center gap-2 py-1.5 text-center text-xs active:opacity-80"
          style={{
            background: "var(--chat-header)",
            color: "var(--muted)",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <EyeOff className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          {t("chat.silent.indicator", { count: silentMembers.length })}
        </button>
      )}

      {/* Messages — bottom-aligned (mt-auto) so a short thread sits just above the
          composer, like a real chat, and stays put when the keyboard opens. */}
      <div
        ref={scrollRef}
        onScroll={onScrolled}
        className="scroll-area doc-scroll flex flex-1 flex-col overflow-y-auto px-3 py-3"
        // Reserve room for the floating composer so the last bubble settles just
        // above it; while scrolling, earlier bubbles pass behind the glass bar.
        style={{ paddingBottom: footerHeight }}
      >
        {/* Bubbles are already on screen (from cache) but their bodies are still
            being pulled from IMAP — a per-bubble shimmer + a tiny header line read
            as "just a short message" to users. A floating pill pinned at the top
            of the thread is the unmissable, chat-native "this is loading" cue;
            it auto-hides the moment bodies arrive. */}
        {fetchingBodies && !loading && messages.length > 0 && (
          <div className="pointer-events-none sticky top-1 z-10 flex justify-center">
            <span
              role="status"
              aria-live="polite"
              className="bubble-enter flex items-center gap-2.5 rounded-full px-5 py-2.5 text-sm font-medium shadow-md"
              style={{
                background: "var(--bubble-in)",
                color: "var(--fg)",
                border: "1px solid var(--border)",
                boxShadow: "0 3px 12px rgba(0,0,0,0.2)",
              }}
            >
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              {t("chat.loadingMessages")}
            </span>
          </div>
        )}
        {loading ? (
          <div className="flex h-full items-center justify-center" style={{ color: "var(--muted)" }}>
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
        ) : error && messages.length === 0 ? (
          // The thread failed to load and there's nothing cached to fall back on
          // (stale bookmark, deleted topic, a chat synced on another device). Give
          // a real recovery path instead of a blank screen with a tiny banner.
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ color: "var(--muted)" }}>
            <AlertCircle className="h-10 w-10" />
            <p className="text-sm" dir="auto">{error}</p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setError(null);
                  setReloadKey((k) => k + 1);
                }}
                className="rounded-lg px-4 py-2 text-sm font-medium"
                style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
              >
                {t("chat.retry")}
              </button>
              <button
                onClick={() => router.push("/chats")}
                className="rounded-lg px-4 py-2 text-sm font-medium"
                style={{ border: "1px solid var(--border)" }}
              >
                {t("error.home")}
              </button>
            </div>
          </div>
        ) : messages.length === 0 ? (
          // A real but empty thread (e.g. a just-created topic) — a calm
          // placeholder, not bare blank space.
          // Saved Messages gets its own invitation to jot the first note.
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center" style={{ color: "var(--muted)" }}>
            {isSelf ? <Bookmark className="h-9 w-9 opacity-60" /> : <Send className="h-9 w-9 opacity-60" />}
            <p className="text-sm">{isSelf ? t("savedMessages.empty") : t("chat.emptyThread")}</p>
          </div>
        ) : (
          <div ref={observeContent} className="mx-auto mt-auto flex w-full max-w-xl flex-col gap-1.5">
            {/* Load older — the earliest history may not be synced yet (staged sync);
                this pulls the previous window on demand. Sits at the very top, so it's
                naturally reached by scrolling up. Hidden once the oldest loaded bubble is
                a conversation-starter (no In-Reply-To ⇒ nothing older in THIS thread) or
                the backfill is globally done. NB: api.syncOlder runs a MAILBOX-wide
                backfill, not a thread-scoped fetch — a tap may pull another thread's
                window and add nothing here, so the user may need to tap again. */}
            {!noOlder && messages.length > 0 && !!messages[0]?.inReplyTo && (
              <div className="flex justify-center py-1">
                <button
                  type="button"
                  onClick={loadOlder}
                  disabled={loadingOlder}
                  className="rounded-full px-3 py-1 text-[0.6875rem] font-medium shadow-sm disabled:opacity-60"
                  style={{ background: "var(--chat-panel)", color: "var(--accent)" }}
                >
                  {loadingOlder ? t("chat.loadingOlder") : t("chat.loadOlder")}
                </button>
              </div>
            )}
            {messages.map((m, i) => {
              const prev = messages[i - 1];
              const showDay = !prev || !sameDay(prev.date, m.date);
              // Resolve the in-reply-to target, but only *quote* it when it's an
              // earlier message — not the bubble right above. Every mail carries
              // an In-Reply-To header for threading (we set it to the last message
              // even on a plain send, so providers keep it in the conversation);
              // rendering that as a Telegram-style reply quote would make every
              // ordinary message look like an explicit reply to the one above it.
              // A reply that jumps *back* to an older message is the meaningful one.
              const replyParent = m.inReplyTo ? byMessageId.get(m.inReplyTo) : undefined;
              // A forwarded message is never a reply to anything in THIS chat:
              // the In-Reply-To it carries is just threading plumbing (a forward
              // into an existing topic is sent as a reply under the hood). So a
              // forward never shows the "reply" card and always earns its own
              // "ציטוט מ:" card — you can't reply, inside another chat, to a
              // message you forwarded from elsewhere.
              const isForward = m.quotedPreview?.kind === "forward";
              const parent =
                replyParent && replyParent.id !== prev?.id && !isForward
                  ? replyParent
                  : undefined;
              // Should the body-quote get its own prominent card? Only when it
              // brings in a *different* source than the one we're replying to —
              // i.e. an external forward (תמי). When it's just the history of the
              // reply target (same person, or the message right above), it's
              // already represented by the bubble/reply card, so we leave it
              // behind the quiet "•••". When in doubt (no author parsed), suppress.
              const qAuthor = m.quotedPreview?.author?.trim().toLowerCase() || "";
              const replyAuthor = (
                replyParent?.fromName ||
                replyParent?.fromEmail ||
                ""
              )
                .trim()
                .toLowerCase();
              const quoteIsReplyHistory =
                !isForward &&
                !!replyParent &&
                (replyParent.id === prev?.id || !qAuthor || qAuthor === replyAuthor);
              const showQuoteCard = !!m.quotedPreview && !quoteIsReplyHistory;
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
              // Recipient deltas vs the cumulative cast (see castMeta): a genuine
              // first-time join, and who (if anyone) was left off this message.
              const { joined, excluded, received } = castMeta[i];
              const castLabel = (e: string) => firstName(castNames.get(e) ?? e);
              const nameOf = (a: string) => castNames.get(a) ?? displayNameFor(null, a);
              return (
                <div
                  key={m.id}
                  data-mid={m.id}
                  className="bubble-enter"
                  style={
                    chatQuery && matches[matchIdx] === m.id
                      ? { borderRadius: 10, outline: "2px solid var(--accent)" }
                      : undefined
                  }
                >
                  {showDay && <DaySeparator ms={m.date} />}
                  {m.id === firstUnreadId && (
                    <UnreadDivider label={t("chat.unreadDivider")} />
                  )}
                  {subjectChanged && (
                    <SystemBubble text={t("chat.subjectChanged", { subject: m.subject!.trim() })} />
                  )}
                  {joined.map((e) => (
                    <SystemBubble key={`+${e}-${m.id}`} text={t("chat.joined", { name: castLabel(e) })} />
                  ))}
                  <Bubble
                    message={m}
                    parent={parent}
                    showQuoteCard={showQuoteCard}
                    onJumpTo={scrollToMatch}
                    accountEmail={accountEmail}
                    inGroup={isGroup}
                    showSender={showSender}
                    onReply={() => setReplyTo(m)}
                    onToggleFlag={() => toggleFlag(m)}
                    onRsvp={(status) => respondRsvp(m, status)}
                    onRetry={() => retrySend(m.id)}
                    awaitingUndo={pendingUndo && pendingTempIdRef.current === m.id}
                    undoLeft={undoLeft}
                    undoTotal={prefs.undoSendSeconds}
                    onSendNow={() => flushPendingNow()}
                    onUndo={undoPending}
                    onActionMouseDown={keepKeyboardNeutral}
                    selectionMode={selectionMode}
                    selected={selectedIds.has(m.id)}
                    onToggleSelect={() => toggleSelect(m.id)}
                    onEnterSelect={() => enterSelect(m.id)}
                    onPressSelect={() => pressSelect(m.id)}
                    onCopyOne={() => {
                      navigator.clipboard
                        .writeText(buildCopyText([m], t))
                        .then(() => setSyncNote(t("chat.copied")))
                        .catch(() => {});
                    }}
                    onForwardOne={() => {
                      enterSelect(m.id);
                      setForwardAsReply(false);
                      setForwardOpen(true);
                    }}
                    onDeleteOne={() => {
                      enterSelect(m.id);
                      setConfirmDelete(true);
                    }}
                  />
                  {excluded.length > 0 && (
                    <ExcludedRecipientsChip
                      out={m.direction === "out"}
                      inGroup={isGroup}
                      message={m}
                      excluded={excluded}
                      received={received}
                      nameOf={nameOf}
                    />
                  )}
                </div>
              );
            })}
            {/* Service card: when you're a blind copy, explain it in-thread and make
                the choice — stay invisible, or step out and join the conversation. */}
            {hiddenAudience.amHidden && (
              <HiddenInThreadCard
                count={hiddenAudience.hiddenFrom.length}
                exposing={willExpose}
                onJoin={joinVisibly}
                onStayHidden={stayHidden}
              />
            )}
          </div>
        )}
      </div>

      {/* Jump-to-latest — a gentle round button that floats just above the
          composer once the user has scrolled up into history, snapping the view
          back down to the newest messages. Hidden while parked near the foot. */}
      {showJumpDown && (
        <button
          onClick={() => {
            // An explicit tap overrides any pending search-jump suppression and
            // re-pins the foot so later growth keeps following the bottom.
            suppressAutoScrollRef.current = false;
            atBottomRef.current = true;
            const el = scroller();
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            setShowJumpDown(false);
          }}
          aria-label={t("chat.jumpToLatest")}
          title={t("chat.jumpToLatest")}
          className="bubble-enter absolute z-20 flex h-10 w-10 items-center justify-center rounded-full shadow-lg active:scale-95"
          style={{
            bottom: footerHeight + 12,
            insetInlineEnd: "0.75rem",
            background: "var(--bubble-in)",
            color: "var(--fg)",
            border: "1px solid var(--border)",
            boxShadow: "0 3px 12px rgba(0,0,0,0.25)",
          }}
        >
          <ChevronDown className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </button>
      )}

      {/* Floating footer — composer + its panels sit ABOVE the message canvas
          (absolute), not below it, so bubbles slide behind the translucent glass
          bar while scrolling. The scroll area reserves footerHeight as padding so
          nothing is permanently hidden. */}
      <div ref={footerRef} className="chat-footer absolute inset-x-0 bottom-0 z-10">
      {bodiesError && (
        <div className="flex items-center justify-center gap-2 px-3 py-1.5 text-xs" style={{ color: "var(--muted)" }}>
          <span>{t("chat.bodiesError")}</span>
          <button onClick={retryBodies} className="font-semibold underline" style={{ color: "var(--accent)" }}>
            {t("chat.retry")}
          </button>
        </div>
      )}

      {/* Unsent-message banner — a persistent, tappable reminder that survives
          scrolling away from the failed bubble. Tap jumps to the first one (where
          the inline retry lives); it disappears as soon as the send succeeds. */}
      {failedSends.length > 0 && (
        <button
          type="button"
          onClick={() => scrollToMatch(failedSends[0].id)}
          className="mx-3 mb-1 mt-1 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium"
          style={{ background: "#fee2e2", color: "#b91c1c" }}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 text-start" dir="auto">
            {failedSends.length === 1
              ? t("chat.unsentOne")
              : t("chat.unsentMany", { count: failedSends.length })}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        </button>
      )}

      {/* The transient toast — only when there are messages on screen; an error
          with an empty thread is shown full-screen above instead. */}
      {error && messages.length > 0 && (
        <div
          className="mx-3 mb-1 mt-1 flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs"
          style={{ background: "#fee2e2", color: "#b91c1c" }}
        >
          <span className="flex-1 text-center" dir="auto">
            {error}
          </span>
          <button onClick={() => setError(null)} aria-label={t("common.close")} className="shrink-0">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* A channel gets its subscription controls where a person gets a composer.
          This is the whole point: the moment you're tired of a newsletter is the
          moment you're looking at it, so leaving lives right there — no settings
          screen, no list to go find the sender in. */}
      {isChannel && !channelWriting ? (
        <ChannelFooter
          muted={contact?.muted ?? false}
          unsubscribedAt={contact?.unsubscribedAt ?? null}
          busy={leaving}
          onMute={toggleChannelMute}
          onLeave={() => setLeaveConfirm(true)}
          onWrite={() => setChannelWriting(true)}
        />
      ) : (
        <>
      {/* Recipient editor — whisper to a subset / loop someone in / drop someone.
          A compact "loop in" affordance for an unedited 1:1, the full bar else.
          Kept above the reply/undo bars so "to"/attach is always the topmost panel. */}
      {isSelf ? null : !isGroup && !recipientsDirty ? (
        <button
          onClick={addRecipient}
          className="mx-3 mt-2 flex items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-[0.6875rem] font-medium"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "var(--muted)" }}
        >
          <UserPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          {t("chat.addSomeone")}
        </button>
      ) : (
        <RecipientBar
          recipients={recipients}
          dirty={recipientsDirty}
          flash={recipientFlash}
          isWhisper={isWhisper}
          onRemove={removeRecipient}
          onAdd={addRecipient}
          onReset={isDraft ? undefined : resetRecipients}
          hiddenFrom={hiddenAudience.amHidden ? hiddenAudience.hiddenFrom : undefined}
          onExpose={commitRecipient}
        />
      )}

      {/* Forward preview — a forward staged from another chat. Type an optional
          note above the composer; send routes to api.forward (one email = note +
          forwarded block). The mode pill cycles רגיל → תוכן בלבד → כקובץ מקור. */}
      {fwd && (
        <div
          className="relative mx-3 mt-2 flex items-start gap-2 rounded-t-lg border-s-4 px-3 py-1.5"
          style={{ background: "var(--chat-header)", borderColor: "var(--accent)" }}
        >
          <CornerUpRight className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-semibold" style={{ color: "var(--accent)" }}>
                {fwd.count > 1
                  ? t("chat.forwardingN", { count: fwd.count })
                  : fwd.sourceName
                    ? t("chat.forwardingFrom", { name: fwd.sourceName })
                    : t("chat.forwarding")}
              </span>
              <button
                type="button"
                onClick={() => setFwdMenu((v) => !v)}
                className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[0.625rem] font-medium"
                style={{ background: "var(--accent)", color: "#fff" }}
                aria-haspopup="menu"
                aria-expanded={fwdMenu}
              >
                <Sliders className="h-3 w-3" />
                {fwd.mode === "eml"
                  ? t("chat.fwd.eml")
                  : fwd.mode === "plain"
                    ? t("chat.fwd.hideSender")
                    : t("chat.fwd.inline")}
              </button>
            </div>
            <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="auto">
              {fwd.mode === "plain" ? t("chat.fwd.noAttribution") : fwd.snippet}
            </div>
          </div>
          <button
            onClick={() => {
              clearPendingForward();
              setFwdMenu(false);
              setFwd(null);
              // In a draft chat the forward IS the reason we're here — cancelling it
              // leaves an unsendable empty thread, so step back out instead (and drop
              // the staged note so it can't resurface in a later new conversation).
              if (isDraft) {
                clearDraftNote();
                router.back();
              }
            }}
            aria-label={t("chat.cancelForward")}
          >
            <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
          </button>

          {fwdMenu && (
            <>
              {/* tap-outside catcher */}
              <button
                type="button"
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-20 cursor-default"
                onClick={() => setFwdMenu(false)}
              />
              <div
                role="menu"
                className="m-pop absolute bottom-full end-2 z-30 mb-2 w-64 origin-bottom overflow-hidden rounded-xl py-1 shadow-lg"
                style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
              >
                <div
                  className="px-3 pb-1 pt-1.5 text-[0.625rem] font-semibold uppercase tracking-wide"
                  style={{ color: "var(--muted)" }}
                >
                  {t("chat.fwd.options")}
                </div>

                {/* Hide sender name === content-only/plain (no "הועבר מ:" attribution) */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={fwd.mode === "plain"}
                  onClick={() =>
                    setFwd((f) =>
                      f ? { ...f, mode: f.mode === "plain" ? "inline" : "plain" } : f,
                    )
                  }
                  className="flex w-full items-start gap-2.5 px-3 py-2 text-start"
                  style={{ color: "var(--fg)" }}
                >
                  <EyeOff className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">{t("chat.fwd.hideSender")}</span>
                    <span className="block text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                      {t("chat.fwd.hideSenderHint")}
                    </span>
                  </span>
                  {fwd.mode === "plain" && (
                    <Check className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  )}
                </button>

                {/* Send as raw .eml attachment (fully faithful original) */}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={fwd.mode === "eml"}
                  onClick={() =>
                    setFwd((f) => (f ? { ...f, mode: f.mode === "eml" ? "inline" : "eml" } : f))
                  }
                  className="flex w-full items-start gap-2.5 px-3 py-2 text-start"
                  style={{ color: "var(--fg)" }}
                >
                  <FileIcon className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">{t("chat.fwd.eml")}</span>
                    <span className="block text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                      {t("chat.fwd.emlHint")}
                    </span>
                  </span>
                  {fwd.mode === "eml" && (
                    <Check className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  )}
                </button>

                <div className="my-1 h-px" style={{ background: "var(--border)" }} />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    clearPendingForward();
                    setFwdMenu(false);
                    setFwd(null);
                    if (isDraft) {
                      clearDraftNote();
                      router.back();
                    }
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-start"
                  style={{ color: "#dc2626" }}
                >
                  <X className="h-4 w-4 shrink-0" />
                  <span className="text-xs font-medium">{t("chat.cancelForward")}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Pending attachment previews */}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pt-2" style={{ background: "var(--chat-header)" }}>
          {files.map((f, i) => (
            <div
              key={`${f.name}-${i}`}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[0.75rem]"
              style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
            >
              <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="max-w-[140px] truncate" dir="auto">{f.name}</span>
              <span style={{ color: "var(--muted)" }}>{formatBytes(f.size)}</span>
              <button
                onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                // It destroys an attachment with no undo, so it gets a real
                // target rather than a 17px glyph sitting next to the name.
                className="-me-1 flex h-7 w-7 items-center justify-center rounded-full active:bg-black/10"
                aria-label={t("chat.removeFile")}
              >
                <X className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* BCC audience indicator — you received this as a blind copy. Tells you, at
          the moment of sending, exactly what this send does: keep you invisible, or
          reveal you to the people who currently can't see you. Amber == exposure. */}
      {hiddenAudience.amHidden && (
        <div
          className="mx-3 mt-2 flex items-start gap-2 rounded-lg px-3 py-1.5 text-[0.6875rem]"
          style={
            willExpose
              ? { background: "#fef3c7", color: "#92400e" }
              : { background: "var(--chat-panel)", color: "var(--muted)", border: "1px solid var(--border)" }
          }
        >
          {willExpose ? (
            <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span dir="auto">
            {willExpose
              ? t("chat.audienceExpose", { count: exposingCount })
              : t("chat.audienceHidden", { count: hiddenAudience.hiddenFrom.length })}
          </span>
        </div>
      )}

      {/* Undo send now lives ON the just-sent bubble (see Bubble's countdown
          control), so there's no separate banner here anymore. */}

      {/* Send-as identity picker — only when there's more than one address */}
      {identities.length > 1 && (
        <div
          className="mx-3 mt-2 flex items-center gap-2 text-[0.75rem]"
          style={{ color: "var(--muted)" }}
        >
          <span>{t("chat.from")}</span>
          <select
            value={fromAddress}
            onChange={(e) => setFromAddress(e.target.value)}
            dir="ltr"
            className="rounded bg-transparent text-[0.75rem] font-medium outline-none"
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

      {/* Draft hint — email allows several drafts in one conversation, but a growing
          stack of cards would crush the composer (which already carries the reply
          card, audience + add-to-chat chips). So the conversation's OTHER unsent
          drafts collapse into a SINGLE bounded line: "N טיוטות בשיחה →". Tapping opens
          the per-conversation drafts list (edit / delete). The composer stays clean.
          It's a PASSIVE reminder only: hidden the moment you're actively composing —
          replying, staging a forward, or once you've typed anything — so it never
          competes with the reply card or your in-progress message. */}
      {!isDraft && shelfDrafts.length > 0 && !replyTo && !fwd && composerEmpty && (
        <button
          type="button"
          onClick={() => setThreadDraftsOpen(true)}
          className="mx-3 mt-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-[0.75rem]"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)", color: "var(--muted)" }}
        >
          <PenLine className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
          <span className="min-w-0 flex-1 truncate text-start" dir="auto">
            {shelfDrafts.length === 1
              ? t("chat.threadDrafts.hintOne")
              : t("chat.threadDrafts.hint", { count: shelfDrafts.length })}
          </span>
          <ChevronLeft className="h-4 w-4 shrink-0 rtl:rotate-180" style={{ color: "var(--muted)" }} />
        </button>
      )}

      {/* Reply preview — sits DIRECTLY above the composer (below attachments /
          audience / identity), flush against the input via `rounded-t-lg`. What
          you're replying to is the immediate context of the text you're typing, so
          it stays glued to the box: the instant you press Send this quote becomes the
          message's In-Reply-To parent. Telegram-style. */}
      {replyTo && (
        <div
          className="relative mx-3 mt-2 flex items-start gap-2 rounded-t-lg border-s-4 px-3 py-1.5"
          style={{ background: "var(--chat-header)", borderColor: "var(--accent)" }}
        >
          <CornerUpLeft className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold" style={{ color: "var(--accent)" }}>
              {replyTo.direction === "out" ? (
                t("chat.you")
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
          <button
            type="button"
            onClick={() => setReplyMenu((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={replyMenu}
            aria-label={t("chat.replyOptions")}
          >
            <Sliders className="h-4 w-4" style={{ color: "var(--muted)" }} />
          </button>
          <button onClick={() => setReplyTo(null)} aria-label={t("chat.cancelReply")}>
            <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
          </button>

          {replyMenu && (
            <>
              <button
                type="button"
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-20 cursor-default"
                onClick={() => setReplyMenu(false)}
              />
              <div
                role="menu"
                className="m-pop absolute bottom-full end-2 z-30 mb-2 w-64 origin-bottom overflow-hidden rounded-xl py-1 shadow-lg"
                style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
              >
                {/* Reply in another chat — email can't carry a real cross-thread
                    reply, so this forwards the message into the chosen chat where
                    your reply becomes the note above it (see the forward flow). */}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const src = replyTo;
                    setReplyMenu(false);
                    setReplyTo(null);
                    enterSelect(src.id);
                    setForwardAsReply(true);
                    setForwardOpen(true);
                  }}
                  className="flex w-full items-start gap-2.5 px-3 py-2 text-start"
                  style={{ color: "var(--fg)" }}
                >
                  <CornerUpRight
                    className="mt-0.5 h-4 w-4 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">{t("chat.replyElsewhere")}</span>
                    <span className="block text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                      {t("chat.replyElsewhereHint")}
                    </span>
                  </span>
                </button>

                <div className="my-1 h-px" style={{ background: "var(--border)" }} />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setReplyMenu(false);
                    setReplyTo(null);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-start"
                  style={{ color: "#dc2626" }}
                >
                  <X className="h-4 w-4 shrink-0" />
                  <span className="text-xs font-medium">{t("chat.cancelReply")}</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Composer */}
      <div className="relative flex items-end gap-2 px-2 py-2">
        {/* Graduated ("progressive") blur. CSS can't ramp blur radius across an
            element, so instead a full-cover backdrop-blur layer is faded in by a
            top→bottom mask: sharp & see-through at the top, fully frosted at the
            bottom. It sits behind the pill/send (-z-10) so it only frosts the
            bubbles sliding underneath, never the composer's own content. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          style={{
            backdropFilter: "blur(14px)",
            WebkitBackdropFilter: "blur(14px)",
            background:
              "linear-gradient(to bottom, transparent 0%, color-mix(in srgb, var(--chat-bg) 65%, transparent) 100%)",
            maskImage: "linear-gradient(to bottom, transparent 0%, #000 70%)",
            WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 70%)",
          }}
        />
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
        {/* Gallery — images & video. On phones this jumps straight to the photos
            app instead of the generic file browser. */}
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            pickFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {/* Camera — `capture` asks the OS to open the camera directly. */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            pickFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <div
          ref={composerPillRef}
          className={
            expandedOpen
              ? "flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl"
              : "flex min-w-0 flex-1 flex-col rounded-2xl px-3 py-1"
          }
          style={{
            background: "var(--chat-panel)",
            border: "1px solid var(--border)",
            boxShadow: "0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.08)",
          }}
        >
          {expandedOpen && (
            <ComposerTools
              editorRef={editorRef}
              onChange={() => {
                const el = editorRef.current;
                setComposerEmpty((el?.innerText ?? "").trim().length === 0);
                scheduleDraftSave();
              }}
              title={
                previewHtml !== null
                  ? t("chat.expanded.previewTitle")
                  : t("chat.expanded.title")
              }
              onClose={() => leaveExpanded()}
              onSend={() => {
                // flushSync, because send() reads `el.innerText` in this same
                // tick: while the preview is up the editor is `display:none`,
                // and innerText on a box that is not rendered returns the text
                // WITHOUT its line breaks. A four-paragraph letter went out
                // with its text/plain part run together into one line — which
                // is what a notification preview, a watch, a screen reader and
                // any plain-text client show — and a message that was only an
                // image read as empty, so the send refused in silence.
                flushSync(() => leaveExpanded());
                void send();
              }}
              sendDisabled={composerEmpty && files.length === 0}
              onAttach={() =>
                finePointer ? fileInputRef.current?.click() : setAttachMenuOpen(true)
              }
              quote={
                !isSelf && !fwd && messages.length > 0
                  ? { on: quoteOn, onToggle: () => setQuoteOn((q) => !q) }
                  : undefined
              }
              preview={{
                disabled: composerEmpty,
                open: previewHtml !== null,
                onToggle: () => {
                  if (previewHtml !== null) {
                    closePreview();
                    return;
                  }
                  const el = editorRef.current;
                  if (el)
                    setPreviewHtml(
                      sanitizeEmailHtml(buildSendHtml(stripEdgeEmptyBlocks(el.innerHTML))),
                    );
                },
              }}
            />
          )}
          {/* The preview sits BESIDE the field, never instead of it: the field
              holds the message, and taking it out of the tree to show a
              picture of the message is how the text got lost the first time
              this was tried. */}
          {previewHtml !== null && (
            <div
              className="letter-page m-fade max-h-[42vh] overflow-y-auto px-3 py-3"
              data-closing={previewClosing || undefined}
              style={{ background: PAPER, color: PAPER_INK }}
            >
              <HtmlBody html={previewHtml} className="email-html text-[1rem] leading-relaxed" />
            </div>
          )}
          <div
            className={
              previewHtml !== null
                ? "hidden"
                : expandedOpen
                  ? "flex items-end"
                  : "flex items-end gap-2"
            }
          >
            <div
              ref={editorRef}
              contentEditable
              role="textbox"
              aria-label={t("chat.message")}
              // While empty, align to the system language so the placeholder sits
              // on the correct side (auto can't detect direction with no content);
              // once there's text, auto detects it per the message's own script.
              dir={composerEmpty ? dirFor(locale) : "auto"}
              data-placeholder={t("chat.message")}
              onInput={(e) => {
                const el = e.currentTarget;
                const typed = (el.innerText ?? "").replace(/ /g, " ").trim();
                // An image is a message too — see the cleanup below.
                const hasImage = !!el.querySelector("img");
                setComposerEmpty(typed.length === 0 && !hasImage);
                // The snapshot is kept up to date on every keystroke, not by
                // the debounced save: leaving within 800ms of typing the first
                // line — which is exactly how a quick message is written —
                // used to find an empty snapshot and park nothing at all.
                if (isDraft) {
                  draftSnapshotRef.current = typed ? { text: typed, html: el.innerHTML } : null;
                }
                composerSnapshotRef.current = {
                  text: typed,
                  html: el.innerHTML,
                  replyTo: replyTo?.messageId ?? null,
                };
                // contentEditable leaves a stray <br> / empty node behind after you
                // type-then-delete (or after a formatting command), so the div is no
                // longer CSS-`:empty` and the placeholder won't come back. Once there's
                // no text left at all, strip that leftover markup so it's truly empty
                // again — and the caret stays put (programmatic innerHTML fires no input).
                // ...but an <img> is content with no text, and wiping it
                // deleted a pasted screenshot in the same frame it appeared —
                // while stripEdgeEmptyBlocks goes out of its way to keep
                // exactly that.
                if (
                  (el.textContent ?? "").length === 0 &&
                  el.childNodes.length > 0 &&
                  !el.querySelector("img")
                ) {
                  el.innerHTML = "";
                }
                scheduleDraftSave();
              }}
              onPaste={(e) => {
                // Defensive: recompute after the pasted content lands so Send
                // enables immediately (don't rely on a follow-up keystroke).
                const el = e.currentTarget;
                requestAnimationFrame(() => {
                  setComposerEmpty((el.innerText ?? "").trim().length === 0);
                  scheduleDraftSave();
                });
              }}
              onKeyDown={(e) => {
                // The shared send-key policy (Ctrl+Enter hatch, desktop-only
                // Enter-to-send, IME-safe) — see handleComposerSendKey for the
                // full contract. keyboardOpen guards the mouse-plugged-into-a-
                // phone case: the pointer query flips fine, but the return key
                // of an on-screen keyboard must still never send.
                handleComposerSendKey(e, {
                  finePointer,
                  // A page has paragraphs: expanded, Enter is always a newline
                  // and the only way out is the button in the bar.
                  enterToSend: prefs.enterToSend && !expandedOpen,
                  keyboardOpen: keyboardOpenRef.current,
                  send: () => void send(),
                });
              }}
              className={
                expandedOpen
                  ? "composer-input letter-page max-h-[42vh] min-h-[9rem] min-w-0 flex-1 overflow-y-auto px-3 py-3 outline-none"
                  : "composer-input max-h-32 min-w-0 flex-1 overflow-y-auto py-1.5 text-sm outline-none"
              }
              style={
                expandedOpen
                  ? {
                      ...composerStyle(),
                      background: PAPER,
                      color: prefs.composeColor || PAPER_INK,
                      // Inline, not a utility class: `.composer-input` in
                      // globals.css sets its own min-height and is emitted
                      // AFTER Tailwind's utilities, so it won the cascade and
                      // the page opened at the height of a one-line row.
                      minHeight: "min(9rem, 42vh)",
                    }
                  : composerStyle()
              }
            />
            {/* The chat-grade formatting bar. It has no place of its own in the
                composer: it appears over the selection, and only while there is
                one. See SelectionFormatBar for why the sticky toolbar it
                replaced was the wrong shape, and why its set stops where
                Telegram's does. */}
            {/* commandsOnly while the page is open: its toolbar already
                offers these, and a popover on top of it — over the very words
                being formatted — is the duplication this design removed. */}
            <SelectionFormatBar
              commandsOnly={expandedOpen}
              editorRef={editorRef}
              onChange={() => {
                const el = editorRef.current;
                setComposerEmpty((el?.innerText ?? "").trim().length === 0);
                scheduleDraftSave();
              }}
            />
            {/* The way to the rest of the tools: colour, highlight, font, size,
                lists, alignment — everything email can carry and a chat message
                should not reach for by accident (see ExpandedComposer). The
                icon is a letterform, not an envelope: an envelope would say
                "a different kind of message", and this is the same message
                with more room.

                Not offered while a forward is staged: that send goes through
                api.forward with the original's body attached, and a second
                surface around it would be a message pretending to be one. */}
            {!expandedOpen && !fwd && (
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setExpandedOpen(true)}
                // Bigger than the bare 24px icon it was, and no taller than
                // the field beside it: the row's height is the editor's, and a
                // button that outgrows it moves the whole composer up. Tight
                // against its neighbours for the same reason — three controls,
                // one cluster, not three separate things.
                className="-mx-0.5 mb-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors active:bg-black/10"
                aria-label={t("chat.expanded.open")}
                title={t("chat.expanded.open")}
              >
                <Type className="h-5 w-5" style={{ color: "var(--muted)" }} />
              </button>
            )}
            {!expandedOpen && (
            <button
              // Desktop's OS dialog already lets you reach photos and any folder,
              // so a mouse skips the menu and opens it straight away. On touch we
              // offer the WhatsApp-style source picker (gallery / camera / files).
              onClick={() =>
                finePointer ? fileInputRef.current?.click() : setAttachMenuOpen(true)
              }
              className="-mx-0.5 mb-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors active:bg-black/10"
              aria-label={t("chat.attachFile")}
            >
              <Paperclip className="h-5 w-5" style={{ color: "var(--muted)" }} />
            </button>
            )}
            {/* Quote toggle — a reply carries a quote of the message it answers by
                default (real email). Tap to send the next messages WITHOUT the quote;
                the threading headers still go, so the "reply" card survives (see the
                In-Reply-To vs quote split). Quiet when on (the default); a clear accent
                "ללא ציטוט" pill when off, so you never forget you turned it off. Only
                shown where there's actually a parent to quote — not while composing a
                forward (that goes via api.forward and ignores this). */}
            {!expandedOpen && !isSelf && !fwd && messages.length > 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setQuoteOn((q) => !q)}
                className="-mx-0.5 mb-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors active:bg-black/10"
                aria-label={quoteOn ? t("chat.quoteOn") : t("chat.quoteOff")}
                title={quoteOn ? t("chat.quoteOnHint") : t("chat.quoteOffHint")}
              >
                {quoteOn ? (
                  <TextQuote className="h-5 w-5" style={{ color: "var(--muted)" }} />
                ) : (
                  <span
                    className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[0.625rem] font-medium"
                    style={{
                      background: "color-mix(in srgb, var(--accent) 15%, transparent)",
                      color: "var(--accent)",
                    }}
                  >
                    <TextQuote className="h-3.5 w-3.5" /> {t("chat.quoteOffLabel")}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
        {/* The send button steps aside while the composer is a page: the page
            has its own, in the bar, and leaving this one beside it would both
            ask the same question twice and squeeze the page into the width of
            a row. */}
        {!expandedOpen && (
        <div className="relative shrink-0">
          {/* Long-press menu: "שלח" / "שמור כטיוטה". Email keeps several drafts per
              conversation, so a hold parks the composer text as a draft instead of
              sending it. */}
          {sendMenuOpen && (
            <>
              <button
                type="button"
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-20 cursor-default"
                onClick={() => setSendMenuOpen(false)}
              />
              <div
                role="menu"
                className="m-pop absolute bottom-full end-0 z-30 mb-2 w-48 origin-bottom overflow-hidden rounded-xl py-1 shadow-lg"
                style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSendMenuOpen(false);
                    void send();
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-start"
                  style={{ color: "var(--fg)" }}
                >
                  <Send className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="text-sm font-medium">{t("common.send")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void saveAsDraft()}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-start"
                  style={{ color: "var(--fg)" }}
                >
                  <PenLine className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="text-sm font-medium">{t("chat.shelf.saveAsDraft")}</span>
                </button>
              </div>
            </>
          )}
          <button
            // Neutral toward the on-screen keyboard: hold the editor's focus only
            // while the keyboard is up (so it stays up for the next message), and
            // never pop it open when it's down — see keepKeyboardNeutral.
            onMouseDown={keepKeyboardNeutral}
            onPointerDown={startSendHold}
            onPointerUp={endSendHold}
            onPointerLeave={endSendHold}
            onPointerCancel={endSendHold}
            // A tap sends; a completed long-press opened the menu and set this ref, so
            // swallow the trailing click so the hold doesn't also fire a send.
            onClick={() => {
              if (sendHeldRef.current) {
                sendHeldRef.current = false;
                return;
              }
              void send();
            }}
            disabled={(composerEmpty && files.length === 0 && !fwd) || forwarding || savingDraft}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
            aria-label={t("common.send")}
          >
            {forwarding || savingDraft ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Send className="h-5 w-5" />
            )}
          </button>
        </div>
        )}
      </div>
        </>
      )}
      </div>

      {/* Leaving a list is a real, outward request that's awkward to undo (you'd
          have to re-subscribe on the sender's site), so it asks first. */}
      {leaveConfirm && (
        <ConfirmDialog
          title={t("chat.channel.confirmTitle")}
          body={t("chat.channel.confirmBody", {
            name: contact ? contact.customName || contact.name : "",
          })}
          confirmLabel={t("chat.channel.leave")}
          confirmIcon={<LogOut className="h-4 w-4" />}
          busy={leaving}
          onConfirm={() => void leaveChannel()}
          onCancel={() => setLeaveConfirm(false)}
        />
      )}
    </div>
  );
}

/**
 * The footer a channel gets instead of a composer — Telegram's "leave channel"
 * bar, over IMAP. Three states, and the copy is careful about which is which:
 *   · not asked yet     → mute / leave
 *   · request sent      → WHEN we asked, plus the honest caveat that the sender
 *                         is the one who has to act, and it takes days
 * "Write anyway" is always there: plenty of lists do read replies, and we never
 * decide for the user that a conversation is impossible.
 */
function ChannelFooter({
  muted,
  unsubscribedAt,
  busy,
  onMute,
  onLeave,
  onWrite,
}: {
  muted: boolean;
  unsubscribedAt: number | null;
  busy: boolean;
  onMute: () => void;
  onLeave: () => void;
  onWrite: () => void;
}) {
  const t = useT();
  return (
    <div
      className="flex flex-col items-stretch gap-1.5 px-3 pb-3 pt-2"
      style={{
        background: "var(--chat-panel)",
        borderTop: "1px solid var(--border)",
      }}
    >
      {unsubscribedAt ? (
        <div className="flex flex-col items-center gap-0.5 py-1 text-center">
          <span className="text-sm font-medium" dir="auto">
            {t("chat.channel.requested", { date: formatListStamp(unsubscribedAt) })}
          </span>
          <span className="text-[0.6875rem]" style={{ color: "var(--muted)" }} dir="auto">
            {t("chat.channel.requestedNote")}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onMute}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-sm font-medium"
            style={{ background: "var(--chat-header)", color: "var(--fg)" }}
          >
            {muted ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
            {muted ? t("chat.channel.unmute") : t("chat.channel.mute")}
          </button>
          <button
            type="button"
            onClick={onLeave}
            disabled={busy}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-sm font-semibold disabled:opacity-60"
            style={{ background: "var(--chat-header)", color: "#dc2626" }}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
            {t("chat.channel.leave")}
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={onWrite}
        className="flex items-center justify-center gap-1.5 py-0.5 text-[0.75rem]"
        style={{ color: "var(--muted)" }}
      >
        <Megaphone className="h-3.5 w-3.5" />
        {t("chat.channel.writeAnyway")}
      </button>
    </div>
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
function participantSummary(parts: AddressDTO[], t: TFunction): string {
  if (parts.length === 0) return "";
  const names = parts.map((p) => firstName(displayNameFor(p.name, p.address ?? "")));
  const shown = names.slice(0, 3).join(", ");
  const extra = names.length > 3 ? ` +${names.length - 3}` : "";
  return `${t("chat.participants", { count: parts.length + 1 })} · ${shown}${extra}`;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

// The editable recipient list for the next message: chips you can drop (whisper
// to a subset), a + to loop someone in, and a private (whisper) hint.
function RecipientBar({
  recipients,
  dirty,
  flash,
  isWhisper,
  onRemove,
  onAdd,
  onReset,
  hiddenFrom,
  onExpose,
}: {
  recipients: AddressDTO[];
  dirty: boolean;
  // Bumped by the parent when a send was blocked for an empty recipient list;
  // each change pulses a red ring to pull the eye here.
  flash: number;
  isWhisper: boolean;
  onRemove: (addr: string) => void;
  onAdd: () => void;
  /**
   * Back to the thread's own cast — omitted where there is no cast.
   *
   * In a conversation that has not been sent yet the bar IS the audience:
   * there is nothing behind it to go back to, and the "reset" it offered
   * would have emptied the recipients and left the person unable to send at
   * all. A command that can only do harm does not belong on screen.
   */
  onReset?: () => void;
  // People who can't see you (you're a blind copy) and aren't yet in the audience —
  // rendered as orange opt-in chips. Tapping one reveals you to that person only.
  hiddenFrom?: AddressDTO[];
  onExpose?: (address: string, name: string | null) => void;
}) {
  const t = useT();
  // The blind-copy opt-ins: hiddenFrom minus anyone you've already added back in.
  const exposeTargets = (hiddenFrom ?? []).filter(
    (h) =>
      !recipients.some(
        (r) => (r.address ?? "").trim().toLowerCase() === (h.address ?? "").trim().toLowerCase(),
      ),
  );
  // The bar's job is letting you DROP recipients, not browse the full roster —
  // that lives in the group profile (tap the header). So we cap the chips to
  // about two lines and fold the rest into a "+N" pill; tapping it expands into
  // a bounded, scrollable list, so even a huge group can't grow the bar forever.
  const [expanded, setExpanded] = useState(false);
  // A brief red ring when `flash` changes (a blocked, no-recipient send). Skip the
  // initial mount so the bar doesn't pulse just for appearing.
  const [flashing, setFlashing] = useState(false);
  const firstFlash = useRef(true);
  useEffect(() => {
    if (firstFlash.current) {
      firstFlash.current = false;
      return;
    }
    setFlashing(true);
    const id = setTimeout(() => setFlashing(false), 700);
    return () => clearTimeout(id);
  }, [flash]);
  const MAX_COLLAPSED = 6;
  const collapsed = !expanded && recipients.length > MAX_COLLAPSED + 1;
  const visible = collapsed ? recipients.slice(0, MAX_COLLAPSED) : recipients;
  const hidden = recipients.length - visible.length;

  return (
    <div
      className="mx-3 mt-2 flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1.5"
      style={{
        background: "var(--chat-panel)",
        border: "1px solid var(--border)",
        boxShadow: flashing ? "0 0 0 2px #dc2626" : "none",
        transition: "box-shadow 0.15s ease",
        // The recipient chips/labels are controls, not content — a tap shouldn't
        // smear a text selection across the names. (Message bodies stay selectable.)
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
        // Expanded, a large group stays bounded — it scrolls instead of pushing
        // the composer off-screen.
        ...(expanded ? { maxHeight: "8.5rem", overflowY: "auto" } : {}),
      }}
    >
      <span className="text-[0.6875rem] font-medium" style={{ color: "var(--muted)" }}>
        {t("chat.to")}
      </span>
      {recipients.length === 0 && (
        <span className="text-[0.6875rem]" style={{ color: "#dc2626" }}>
          {t("chat.addAtLeastOne")}
        </span>
      )}
      {visible.map((r, i) => (
        <span
          key={r.address ?? i}
          className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.75rem]"
          style={{ background: "var(--chat-header)" }}
          dir="auto"
        >
          <ContactTooltip email={r.address} name={r.name}>
            {firstName(displayNameFor(r.name, r.address ?? ""))}
          </ContactTooltip>
          <button onClick={() => onRemove(r.address ?? "")} aria-label={t("chat.removeRecipient")}>
            <X className="h-3 w-3" style={{ color: "var(--muted)" }} />
          </button>
        </span>
      ))}
      {collapsed && (
        <button
          onClick={() => setExpanded(true)}
          dir="ltr"
          className="rounded-full px-2 py-0.5 text-[0.75rem] font-medium"
          style={{ background: "var(--chat-header)", color: "var(--accent)" }}
          aria-label={t("chat.showMoreRecipients", { count: hidden })}
        >
          +{hidden}
        </button>
      )}
      {expanded && recipients.length > MAX_COLLAPSED + 1 && (
        <button
          onClick={() => setExpanded(false)}
          className="text-[0.6875rem] underline"
          style={{ color: "var(--muted)" }}
        >
          {t("chat.showFewer")}
        </button>
      )}
      {exposeTargets.length > 0 && onExpose && (
        <ExposeChips targets={exposeTargets} onExpose={onExpose} />
      )}
      <button
        onClick={onAdd}
        className="flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[0.75rem] font-medium"
        style={{ color: "var(--accent)" }}
      >
        <UserPlus className="h-3.5 w-3.5" /> {t("chat.attach")}
      </button>
      {isWhisper && (
        <span
          className="flex items-center gap-0.5 text-[0.6875rem] font-medium"
          style={{ color: "var(--accent)" }}
          title={t("chat.privateHint")}
        >
          <Lock className="h-3 w-3" /> {t("chat.private")}
        </span>
      )}
      {dirty && onReset && (
        <button
          onClick={onReset}
          className="text-[0.6875rem] underline"
          style={{ color: "var(--muted)" }}
        >
          {t("chat.reset")}
        </button>
      )}
    </div>
  );
}

// Orange opt-in chips for a blind-copy chat: the people who can't see you yet.
// Many collapse into one amber "N can't see you" pill (so the bar never floods);
// tapping it expands the roster. Each chip is a deliberate reveal — tap = step out
// of the shadows toward THAT person only, never a default. (Dashed border = not yet
// included; tapping graduates them into a normal, removable recipient chip.)
function ExposeChips({
  targets,
  onExpose,
}: {
  targets: AddressDTO[];
  onExpose: (address: string, name: string | null) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const MAX = 4;
  const collapsed = targets.length > MAX + 1 && !open;
  if (collapsed) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.75rem] font-medium active:scale-95"
        style={{ background: "#fef3c7", color: "#92400e" }}
        title={t("chat.exposeSummary", { count: targets.length })}
        aria-label={t("chat.exposeSummary", { count: targets.length })}
      >
        <EyeOff className="h-3.5 w-3.5" /> {targets.length}
      </button>
    );
  }
  return (
    <>
      {targets.map((h, i) => {
        const name = displayNameFor(h.name, h.address ?? "");
        return (
          <button
            key={h.address ?? i}
            onClick={() => onExpose(h.address ?? "", h.name ?? null)}
            className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.75rem] font-medium active:scale-95"
            style={{ color: "#92400e", background: "transparent", border: "1px dashed #f59e0b" }}
            title={t("chat.exposeOne", { name })}
            aria-label={t("chat.exposeOne", { name })}
            dir="auto"
          >
            <Eye className="h-3 w-3" /> {firstName(name)}
          </button>
        );
      })}
      {open && (
        <button
          onClick={() => setOpen(false)}
          className="text-[0.6875rem] underline"
          style={{ color: "var(--muted)" }}
        >
          {t("chat.showFewer")}
        </button>
      )}
    </>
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


// Dedup previews across bubbles AND re-mounts: a link-heavy thread (or the same
// URL repeated) would otherwise fire one request per bubble. The in-flight promise
// is shared, so concurrent mounts of the same URL ride a single fetch.
const linkPreviewCache = new Map<string, Promise<LinkPreviewDTO | null>>();
function loadLinkPreview(url: string): Promise<LinkPreviewDTO | null> {
  let p = linkPreviewCache.get(url);
  if (!p) {
    p = api
      .linkPreview(url)
      .then((r) => r.preview)
      .catch(() => null);
    linkPreviewCache.set(url, p);
  }
  return p;
}

// A shared link unfurled into a card (title / description / image), fetched
// lazily through our server-side preview endpoint.
function LinkPreview({ url }: { url: string }) {
  const [preview, setPreview] = useState<LinkPreviewDTO | null>(null);
  useEffect(() => {
    let alive = true;
    loadLinkPreview(url).then((p) => {
      if (alive) setPreview(p);
    });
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
          <div className="text-[0.625rem] uppercase tracking-wide" style={{ color: "var(--muted)" }}>
            {preview.siteName}
          </div>
        )}
        {preview.title && (
          <div className="line-clamp-2 text-[0.8125rem] font-semibold" dir="auto">
            {preview.title}
          </div>
        )}
        {preview.description && (
          <div
            className="mt-0.5 line-clamp-2 text-[0.75rem]"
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

// A voice note / audio attachment with a custom, in-theme player (the native
// <audio controls> is bulky and off-brand, and has no download). Play/pause +
// scrubber + duration + a download button, all on the app's accent/muted palette.
//
// Zero-state (att carries IMAP coordinates): fetch the part through the relay and
// play from a blob URL THIS component owns — created on mount, revoked on unmount —
// so the periodic poll's blob churn can't yank it out from under a not-yet-loaded
// <audio>. Server path (no imapUid) uses the inline download endpoint directly.
function AudioPlayer({ att, messageId }: { att: AttachmentDTO; messageId: string }) {
  const t = useT();
  // The bytes the user just sent are cached locally → instant, no IMAP fetch (and it
  // works before this message's Sent UID is reconciled). Falls back to the lazy
  // relay fetch (download from someone else / after a refresh).
  const cached = getSentAttachment(messageId, att.index);
  const lazy = !cached && att.imapUid != null && !!att.mailbox;
  const [blobUrl, setBlobUrl] = useState<string | null>(cached);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    cached ? "ready" : lazy ? "loading" : "ready",
  );
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [dur, setDur] = useState(0);
  const [cur, setCur] = useState(0);
  // The fetch can succeed yet the browser still can't decode the codec (e.g. an
  // .amr / 3gp voice note). We degrade gracefully: disable play, keep download.
  const [playable, setPlayable] = useState(true);

  useEffect(() => {
    if (!lazy) return;
    let cancelled = false;
    let created: string | null = null;
    setStatus("loading");
    fetchAttachmentBlob(att.mailbox!, att.imapUid!, att.index)
      .then((f) => {
        if (cancelled) return;
        if (!f) {
          setStatus("error");
          return;
        }
        created = f.url;
        setBlobUrl(f.url);
        setStatus("ready");
        // Clear any earlier <audio> onError — notably the 404 from the dead server
        // URL we briefly pointed at before this message's Sent UID was reconciled.
        // Without this reset the play button stays stuck on the ⚠ even though the
        // freshly-fetched blob is perfectly playable.
        setPlayable(true);
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [lazy, att.mailbox, att.imapUid, att.index]);

  // Prefer the in-memory blob (just-sent cache or the lazy relay fetch) over the
  // server endpoint, which is dead in zero-state.
  const src = blobUrl ?? (lazy ? null : `${att.url}?inline=1`);
  const downloadHref = blobUrl ?? (lazy ? null : att.url);
  const fmt = (s: number) => {
    if (!isFinite(s) || s < 0) s = 0;
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
  };
  const pct = dur ? (cur / dur) * 100 : 0;

  return (
    <div
      className="flex items-center gap-2 rounded-lg px-2 py-1.5"
      style={{ background: "rgba(0,0,0,0.06)" }}
      dir="ltr"
    >
      <button
        type="button"
        onClick={() => {
          const a = audioRef.current;
          if (!a) return;
          if (a.paused) a.play().catch(() => setPlayable(false));
          else a.pause();
        }}
        disabled={status !== "ready" || !playable}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
        style={{ background: "var(--accent)", color: "#fff" }}
        aria-label={playing ? "Pause" : "Play"}
      >
        {status === "loading" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : !playable ? (
          <AlertCircle className="h-4 w-4" />
        ) : playing ? (
          <Pause className="h-4 w-4" />
        ) : (
          <Play className="h-4 w-4" />
        )}
      </button>

      <div className="min-w-0 flex-1">
        <div
          className="h-1.5 w-full cursor-pointer overflow-hidden rounded-full"
          style={{ background: "rgba(0,0,0,0.15)" }}
          onClick={(e) => {
            const a = audioRef.current;
            if (!a || !dur) return;
            const r = e.currentTarget.getBoundingClientRect();
            a.currentTime = ((e.clientX - r.left) / r.width) * dur;
          }}
        >
          <div
            className="h-full rounded-full"
            style={{ width: `${pct}%`, background: "var(--accent)" }}
          />
        </div>
        <div className="mt-0.5 truncate text-[0.625rem]" style={{ color: "var(--muted)" }}>
          {status === "error"
            ? "—"
            : !playable
              ? att.filename || "audio"
              : `${fmt(cur)} / ${fmt(dur)}`}
        </div>
      </div>

      <a
        href={downloadHref ?? undefined}
        download={att.filename ?? "audio"}
        className={`shrink-0 ${downloadHref ? "" : "pointer-events-none opacity-40"}`}
        style={{ color: "var(--muted)" }}
        aria-label={t("chat.download")}
      >
        <Download className="h-4 w-4" />
      </a>

      <audio
        ref={audioRef}
        src={src ?? undefined}
        preload="metadata"
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setPlayable(false)}
        className="hidden"
      />
    </div>
  );
}

// A downloadable attachment. In zero-state the bytes aren't pre-fetched (att carries
// IMAP coordinates instead): we pull the part via the relay on click, then trigger
// the download — so a chat full of files doesn't download them all on open. In the
// server path (no imapUid) the plain href download endpoint still works.
function AttachmentChip({ att, messageId }: { att: AttachmentDTO; messageId: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  // The bytes being looked at right now, if any — the in-app viewer owns them.
  const [viewing, setViewing] = useState(false);
  // Where the eye was when it was tapped: the viewer grows out of that point.
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  // Just-sent bytes are cached locally → download straight from the blob (instant,
  // and works before this message's Sent UID is reconciled).
  const cached = getSentAttachment(messageId, att.index);
  const lazy = !cached && att.imapUid != null && !!att.mailbox;
  // In the app nothing downloads by itself: saveFile() hands the bytes to
  // Android, which is the only thing here that can write a file the person will
  // find. It also means we KNOW whether the file landed, so say so — the old
  // silent `<a download>` was indistinguishable from a dead button.
  const nativeSave = isNativeShell();
  const report = (ok: boolean) => {
    if (!nativeSave) return;
    if (ok) toastSuccess(t("file.saved"));
    else pushToast({ kind: "warning", message: t("file.saveFailed") });
  };

  // Tapping a file SHOWS it; the arrow beside it saves it. That is the order
  // people actually want — you look at an invoice far more often than you file
  // it — and it retires the separate eye, for the same reason the mail bubble's
  // "expand" chip went: the thing itself is the obvious target.
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const got = await loadBytes();
      report(
        got ? await saveFile(got.blob, att.filename ?? got.filename ?? "attachment") : false,
      );
    } catch {
      /* a failed save just leaves the button tappable to retry */
      report(false);
    } finally {
      setBusy(false);
    }
  };

  // Fetches the bytes, for whichever of the two wants them. On the preview path
  // this runs with the viewer ALREADY on screen: an attachment still in the
  // mailbox takes a second to come down, and opening after it arrived put that
  // second between the finger and the window.
  const loadBytes = async (): Promise<{ blob: Blob; filename?: string } | null> => {
    const cachedBytes = getSentAttachmentBlob(messageId, att.index);
    if (cachedBytes) return { blob: cachedBytes };
    if (lazy) {
      const f = await fetchAttachmentBlob(att.mailbox!, att.imapUid!, att.index);
      if (f) {
        setTimeout(() => URL.revokeObjectURL(f.url), 10_000);
        // The part carries a name of its own, which is the better one when the
        // chip has none.
        return { blob: f.blob, filename: f.filename };
      }
    }
    if (att.url) {
      const res = await fetch(att.url, { credentials: "same-origin" });
      if (res.ok) return { blob: await res.blob() };
    }
    return null;
  };
  const chip = (
    <button
      type="button"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        // The viewer grows out of the file it is showing.
        setOrigin({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        setViewing(true);
      }}
      aria-label={t("chat.previewFile")}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start active:opacity-80"
      style={{ background: "rgba(0,0,0,0.06)" }}
      dir="rtl"
    >
      <FileIcon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.75rem] font-medium" dir="auto">
          {att.filename || t("chat.attachment")}
        </div>
        {att.size > 0 && (
          <div className="text-[0.625rem]" style={{ color: "var(--muted)" }}>
            {formatBytes(att.size)}
          </div>
        )}
      </div>
    </button>
  );
  return (
    <div className="flex items-center gap-1">
      {chip}
      <button
        type="button"
        onClick={() => void save()}
        disabled={busy}
        aria-label={t("preview.save")}
        title={t("preview.save")}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg active:opacity-80"
        style={{ background: "rgba(0,0,0,0.06)", color: "var(--muted)" }}
      >
        <Download className={`h-4 w-4 ${busy ? "animate-pulse" : ""}`} />
      </button>
      {viewing && (
        <FilePreview
          load={async () => (await loadBytes())?.blob ?? null}
          filename={att.filename ?? "attachment"}
          mime={att.contentType}
          origin={origin}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}

// "Download all" — shown above a message that carries more than one file, so the
// user can grab the whole batch in one tap instead of every chip. Each part is
// pulled exactly the way a single chip would (just-sent local cache → lazy relay
// fetch from IMAP → plain href) and saved in turn, spaced slightly apart so the
// browser starts each download cleanly (it may ask once to allow several files).
function DownloadAllButton({
  attachments,
  messageId,
}: {
  attachments: AttachmentDTO[];
  messageId: string;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const downloadAll = async () => {
    if (busy) return;
    setBusy(true);
    // In the app each file goes through Android (see saveFile), which reports
    // back — so the batch can say how many of them actually landed.
    const native = isNativeShell();
    let saved = 0;
    try {
      for (const att of attachments) {
        const cached = getSentAttachment(messageId, att.index);
        let src: Blob | string | null = null;
        let revoke: string | null = null;
        if (cached) {
          src = getSentAttachmentBlob(messageId, att.index) ?? cached;
        } else if (att.imapUid != null && att.mailbox) {
          const f = await fetchAttachmentBlob(att.mailbox, att.imapUid, att.index);
          if (f) {
            src = f.blob;
            revoke = f.url;
          }
        } else {
          src = att.url;
        }
        if (!src) continue;
        if (await saveFile(src, att.filename ?? "attachment")) saved++;
        if (revoke) {
          const done = revoke;
          setTimeout(() => URL.revokeObjectURL(done), 10_000);
        }
        // Let the browser register each download before firing the next.
        await new Promise((r) => setTimeout(r, 350));
      }
    } catch {
      /* a failed batch just leaves the button tappable to retry */
    } finally {
      if (native) {
        if (saved === 0) pushToast({ kind: "warning", message: t("file.saveFailed") });
        else if (saved === 1) toastSuccess(t("file.saved"));
        else toastSuccess(t("file.savedMany", { n: String(saved) }));
      }
      setBusy(false);
    }
  };
  return (
    <button
      onClick={downloadAll}
      disabled={busy}
      className="flex items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-[0.75rem] font-semibold active:opacity-80"
      style={{ background: "rgba(0,0,0,0.06)", color: "var(--accent)" }}
      dir="rtl"
    >
      <Download className={`h-4 w-4 shrink-0 ${busy ? "animate-pulse" : ""}`} />
      {busy ? t("chat.downloadingAll") : t("chat.downloadAll")}
    </button>
  );
}

// Fetch an image attachment's bytes as an object URL — from the just-sent local
// cache (instant) or a lazy relay fetch from IMAP (received / old). Shared by the
// inline thumbnail and the full-screen viewer.
function useAttachmentImage(
  att: AttachmentDTO,
  messageId: string,
): { url: string | null; status: "loading" | "ready" | "error" } {
  const cached = getSentAttachment(messageId, att.index);
  const lazy = !cached && att.imapUid != null && !!att.mailbox;
  const [url, setUrl] = useState<string | null>(cached);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    cached ? "ready" : lazy ? "loading" : "error",
  );
  useEffect(() => {
    if (cached) {
      setUrl(cached);
      setStatus("ready");
      return;
    }
    if (!lazy) {
      setStatus("error");
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    setUrl(null);
    setStatus("loading");
    fetchAttachmentBlob(att.mailbox!, att.imapUid!, att.index)
      .then((f) => {
        if (cancelled) return;
        if (!f) {
          setStatus("error");
          return;
        }
        created = f.url;
        setUrl(f.url);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [cached, lazy, att.mailbox, att.imapUid, att.index]);
  return { url, status };
}

// An inline image preview: a skeleton while loading, opens the full-screen viewer on
// tap, falls back to the plain download chip if the bytes can't be had.
function ImagePreview({
  att,
  messageId,
  compact = false,
  siblings,
  overlayCount = 0,
}: {
  att: AttachmentDTO;
  messageId: string;
  // In a multi-image grid: a fixed square cell (object-cover) instead of the full
  // bounded thumbnail.
  compact?: boolean;
  // The other images in the same message — so the viewer can swipe between them.
  siblings?: AttachmentDTO[];
  // On a capped grid's last visible cell: how many MORE images are hidden behind it
  // (renders a "+N" overlay; the gallery still reaches all of them).
  overlayCount?: number;
}) {
  const { url: blobUrl, status } = useAttachmentImage(att, messageId);
  const [open, setOpen] = useState(false);
  const [decoded, setDecoded] = useState(false); // <img> painted → fade it in

  // Can't fetch the bytes (no coordinates / fetch failed) → the honest download chip.
  if (status === "error") return <AttachmentChip att={att} messageId={messageId} />;

  if (status === "loading" || !blobUrl) {
    return (
      <div
        className={`flex animate-pulse items-center justify-center rounded-lg ${compact ? "h-28 w-28" : "h-40 w-40"}`}
        style={{
          background:
            "linear-gradient(110deg, rgba(0,0,0,0.05) 30%, rgba(0,0,0,0.10) 50%, rgba(0,0,0,0.05) 70%)",
        }}
      >
        <ImageIcon className="h-6 w-6" style={{ color: "var(--muted)", opacity: 0.5 }} />
      </div>
    );
  }

  const group = siblings && siblings.length > 1 ? siblings : [att];
  const startIndex = Math.max(0, group.indexOf(att));
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative block overflow-hidden rounded-lg transition-transform active:scale-[0.98]"
        style={{ background: "rgba(0,0,0,0.06)" }}
        aria-label={att.filename || "image"}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={blobUrl}
          alt={att.filename || "image"}
          className={compact ? "h-28 w-28 object-cover" : "object-contain"}
          style={{
            ...(compact ? {} : { maxWidth: "16rem", maxHeight: "18rem" }),
            opacity: decoded ? 1 : 0,
            transition: "opacity 250ms ease",
          }}
          loading="lazy"
          onLoad={() => setDecoded(true)}
          onError={() => setDecoded(true)}
        />
        {overlayCount > 0 && (
          <div
            className="absolute inset-0 flex items-center justify-center text-2xl font-semibold text-white"
            style={{ background: "rgba(0,0,0,0.5)" }}
          >
            +{overlayCount}
          </div>
        )}
      </button>

      {open && (
        <Lightbox
          images={group}
          messageId={messageId}
          startIndex={startIndex}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

// Full-screen image viewer / gallery. Fades + scales in; drag down to dismiss; swipe
// (or arrows) to move between a message's images; double-tap to zoom. Portaled to the
// body so it sits above every panel.
function Lightbox({
  images,
  messageId,
  startIndex,
  onClose,
}: {
  images: AttachmentDTO[];
  messageId: string;
  startIndex: number;
  onClose: () => void;
}) {
  const t = useT();
  const [index, setIndex] = useState(startIndex);
  const [shown, setShown] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [zoom, setZoom] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const lastTap = useRef(0);
  const att = images[index];
  const { url, status } = useAttachmentImage(att, messageId);
  const multi = images.length > 1;

  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  useOnEscape(onClose);

  const close = () => {
    setShown(false);
    window.setTimeout(onClose, 180); // let the fade-out play
  };
  const go = (delta: number) => {
    setZoom(false);
    setDragY(0);
    setIndex((i) => (i + delta + images.length) % images.length);
  };

  const dragging = start.current != null && dragY > 0;
  const onTouchStart = (e: React.TouchEvent) => {
    start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (start.current == null || zoom) return;
    const dy = e.touches[0].clientY - start.current.y;
    const dx = e.touches[0].clientX - start.current.x;
    // Vertical drag dismisses; a horizontal swipe is handled on release (navigate).
    if (Math.abs(dy) > Math.abs(dx)) setDragY(Math.max(0, dy));
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = start.current;
    start.current = null;
    if (s && !zoom) {
      const dx = e.changedTouches[0].clientX - s.x;
      const dy = e.changedTouches[0].clientY - s.y;
      if (multi && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
        // Swipe horizontally to the next/prev image (RTL-agnostic: left = forward).
        go(dx < 0 ? 1 : -1);
        return;
      }
      if (dragY > 110) {
        close();
        return;
      }
    }
    // A tap (no real drag): a quick second tap toggles zoom (double-tap).
    if (dragY < 10) {
      if (e.timeStamp - lastTap.current < 300) {
        setZoom((z) => !z);
        lastTap.current = 0;
      } else {
        lastTap.current = e.timeStamp;
      }
    }
    setDragY(0);
  };

  if (typeof document === "undefined") return null;
  // Backdrop dims less as you drag the image away; chrome (buttons) hides while dragging.
  const backdrop = shown ? Math.max(0.88 - dragY / 600, 0.2) : 0;
  const arrowCls =
    "absolute top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-white";
  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{
        background: `rgba(0,0,0,${backdrop})`,
        transition: dragging ? "none" : "background 180ms ease",
      }}
      onClick={close}
      role="dialog"
      aria-modal="true"
    >
      {status === "error" || !url ? (
        <Loader2 className="h-7 w-7 animate-spin" style={{ color: "rgba(255,255,255,0.7)" }} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={index}
          src={url}
          alt={att.filename || "image"}
          className={`max-h-full max-w-full object-contain ${zoom ? "cursor-zoom-out" : "cursor-zoom-in"}`}
          style={{
            transform: `translateY(${dragY}px) scale(${shown ? (zoom ? 2 : 1) : 0.92})`,
            opacity: shown ? 1 : 0,
            transition: dragging ? "none" : "transform 200ms ease, opacity 180ms ease",
          }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setZoom((z) => !z);
          }}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        />
      )}

      <div
        className="absolute inset-x-0 top-0 flex items-center justify-between p-4"
        style={{ opacity: shown && !dragging ? 1 : 0, transition: "opacity 180ms ease" }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
          className="flex h-10 w-10 items-center justify-center rounded-full text-white"
          style={{ background: "rgba(0,0,0,0.5)" }}
          aria-label="סגור"
        >
          <X className="h-5 w-5" />
        </button>
        {multi && (
          <span className="text-[0.8125rem] font-medium" style={{ color: "rgba(255,255,255,0.9)" }}>
            {index + 1} / {images.length}
          </span>
        )}
        {url ? (
          <a
            href={url}
            download={att.filename ?? "image"}
            onClick={(e) => e.stopPropagation()}
            className="flex h-10 w-10 items-center justify-center rounded-full text-white"
            style={{ background: "rgba(0,0,0,0.5)" }}
            aria-label={t("chat.download")}
          >
            <Download className="h-5 w-5" />
          </a>
        ) : (
          <span className="h-10 w-10" />
        )}
      </div>

      {multi && !zoom && (
        <div style={{ opacity: shown && !dragging ? 1 : 0, transition: "opacity 180ms ease" }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            className={`${arrowCls} start-2`}
            style={{ background: "rgba(0,0,0,0.5)" }}
            aria-label="הקודם"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            className={`${arrowCls} end-2`}
            style={{ background: "rgba(0,0,0,0.5)" }}
            aria-label="הבא"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}

// A package-tracking card lifted out of a shipping email — one tap to track.
function TrackingCard({ t }: { t: TrackingDTO }) {
  const tr = useT();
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
        <div className="text-[0.8125rem] font-semibold">{tr("chat.tracking")}</div>
        <div className="truncate text-[0.6875rem]" style={{ color: "var(--muted)" }} dir="ltr">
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
      className="my-1 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[0.8125rem] font-semibold"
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
  const t = useT();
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
      <span className="text-[0.6875rem] font-medium opacity-90">
        {copied ? t("chat.otp.copied") : t("chat.otp.copy")}
      </span>
    </button>
  );
}

// A meeting invite rendered as a card with one-tap RSVP — email's calendar
// machinery (iMIP) dressed as a familiar interactive message.
function fmtEventWhen(cal: CalendarEventDTO): string {
  if (cal.start == null) return "";
  const loc = intlLocale();
  const start = new Date(cal.start);
  const date = start.toLocaleDateString(loc, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  if (cal.allDay) return date;
  const t = (ms: number) =>
    new Date(ms).toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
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
      className="flex-1 rounded-md py-1 text-[0.75rem] font-semibold"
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
  const t = useT();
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
        <span className="text-[0.75rem] font-semibold">{t("chat.invite")}</span>
      </div>
      <div className="px-2.5 py-2">
        <div className="text-[0.875rem] font-bold" dir="auto">
          {cal.summary || t("common.noSubject")}
        </div>
        {when && (
          <div
            className="mt-1 flex items-center gap-1 text-[0.75rem]"
            style={{ color: "var(--muted)" }}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            {when}
          </div>
        )}
        {cal.location && (
          <div
            className="mt-0.5 flex items-center gap-1 text-[0.75rem]"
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
              label={t("chat.rsvp.accept")}
              color="#16a34a"
              active={rsvpStatus === "ACCEPTED"}
              onClick={() => onRsvp("accepted")}
            />
            <RsvpButton
              label={t("chat.rsvp.maybe")}
              color="#d97706"
              active={rsvpStatus === "TENTATIVE"}
              onClick={() => onRsvp("tentative")}
            />
            <RsvpButton
              label={t("chat.rsvp.decline")}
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

// Shown inside a bubble while its body is still being fetched from IMAP — a
// gentle two-line shimmer instead of a bare "…", so the bubble feels alive and
// hints that text is on its way.
function BodySkeleton() {
  const t = useT();
  return (
    <div className="my-0.5 flex flex-col gap-1.5" role="status" aria-label={t("chat.loadingContent")}>
      <span className="skeleton-line h-2.5 w-44 max-w-full" />
      <span className="skeleton-line h-2.5 w-52 max-w-full" />
      <span className="skeleton-line h-2.5 w-28 max-w-full" />
    </div>
  );
}

// A centered, non-bubble line for email events with no chat equivalent.
function SystemBubble({ text }: { text: string }) {
  return (
    <div className="my-2 flex justify-center">
      <span
        className="max-w-[88%] truncate rounded-lg px-3 py-1 text-[0.6875rem] shadow-sm"
        style={{ background: "var(--chat-panel)", color: "var(--muted)" }}
        dir="auto"
        title={text}
      >
        {text}
      </span>
    </div>
  );
}

// In-thread service card for a blind-copy conversation: it names the fact (you're
// here invisibly), how many can't see you, and offers the one real choice. The
// active option is filled so the current stance is always obvious. "Join visibly"
// is a one-way door — once you've spoken where someone can see it, they know.
function HiddenInThreadCard({
  count,
  exposing,
  onJoin,
  onStayHidden,
}: {
  count: number;
  exposing: boolean;
  onJoin: () => void;
  onStayHidden: () => void;
}) {
  const t = useT();
  const active = { background: "var(--accent)", color: "#fff" };
  const idle = { background: "var(--chat-bg)", color: "var(--muted)", border: "1px solid var(--border)" };
  return (
    <div className="my-3 flex justify-center px-3">
      <div
        className="w-full max-w-[92%] rounded-xl px-3.5 py-3 text-[0.75rem] shadow-sm"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        <div className="mb-1 flex items-center gap-1.5 font-semibold" style={{ color: "var(--accent)" }}>
          <EyeOff className="h-4 w-4 shrink-0" />
          {t("chat.hiddenCardTitle")}
        </div>
        <p className="mb-2.5 leading-relaxed" style={{ color: "var(--muted)" }} dir="auto">
          {t("chat.hiddenCardBody", { count })}
        </p>
        <div className="flex items-center gap-2">
          <button
            onClick={onJoin}
            className="flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold active:scale-95"
            style={exposing ? active : idle}
          >
            <Eye className="h-3.5 w-3.5" /> {t("chat.joinVisibly")}
          </button>
          <button
            onClick={onStayHidden}
            className="flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold active:scale-95"
            style={!exposing ? active : idle}
          >
            <EyeOff className="h-3.5 w-3.5" /> {t("chat.stayHidden")}
          </button>
        </div>
      </div>
    </div>
  );
}

// A single compact marker on a partial send — one chip regardless of how many
// were left off, so it never clutters even when most of a large group was
// excluded. Tapping opens the full who-got-it / who-didn't sheet. This replaces
// the old (and untrue) "X was removed from the conversation" line: nobody left —
// this one message simply went to a subset of the cast.
function ExcludedRecipientsChip({
  out,
  inGroup,
  message,
  excluded,
  received,
  nameOf,
}: {
  out: boolean;
  // In a group, an incoming bubble is inset by its sender-avatar column; the
  // chip lives in a separate row below and must match that inset, or it drifts
  // out under the avatar instead of sitting under the bubble it annotates.
  inGroup?: boolean;
  message: MessageDTO;
  excluded: string[];
  received: string[];
  nameOf: (addr: string) => string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label =
    excluded.length === 1
      ? t("chat.notSentToOne", { name: firstName(nameOf(excluded[0])) })
      : t("chat.notSentToMany", { count: excluded.length });
  return (
    <div
      className={`mt-0.5 flex ${out ? "justify-end" : "justify-start"}`}
      dir="rtl"
      // Match the bubble's leading avatar column (MSG_AVATAR_SIZE + gap-1.5)
      // so the chip aligns under the bubble, not under the avatar. Incoming
      // group bubbles only — outgoing and 1:1s carry no avatar.
      style={
        inGroup && !out ? { paddingInlineStart: MSG_AVATAR_SIZE + 6 } : undefined
      }
    >
      <button
        onClick={() => setOpen(true)}
        dir="auto"
        className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.65625rem] active:scale-95"
        style={{
          background: "var(--chat-panel)",
          color: "var(--muted)",
          border: "1px solid var(--border)",
        }}
        title={t("chat.partialHint")}
      >
        <EyeOff className="h-3 w-3" />
        <span dir="auto">{label}</span>
      </button>
      {open && (
        <MessageRecipientsSheet
          message={message}
          received={received}
          excluded={excluded}
          nameOf={nameOf}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

// Who could actually see one message vs who was left off it — surfaced on demand
// so the timeline stays clean. A floating card over a frosted-glass backdrop: the
// conversation behind is blurred and inert, while the triggering message and this
// card stay sharp above it. Tap the backdrop, the ✕, or device Back to dismiss;
// the list scrolls if it outgrows the card.
function MessageRecipientsSheet({
  message,
  received,
  excluded,
  nameOf,
  onClose,
}: {
  message: MessageDTO;
  received: string[];
  excluded: string[];
  nameOf: (addr: string) => string;
  onClose: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  useBackClose(onClose);
  const total = received.length + excluded.length;
  const out = message.direction === "out";
  const previewRaw = (message.bodyText?.trim() || message.snippet || "")
    .replace(/\s+/g, " ")
    .trim();
  const preview = previewRaw.length > 200 ? `${previewRaw.slice(0, 200)}…` : previewRaw;
  if (typeof document === "undefined") return null;
  // Portal to <body>: the message wrapper carries a persisted `transform` (the
  // `bubble-enter` animation uses fill-mode `both`), which would otherwise trap a
  // `position: fixed` overlay inside that one bubble instead of the viewport.
  return createPortal(
    <div
      className="m-backdrop fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 p-4"
      style={{
        background: "rgba(0,0,0,0.35)",
        backdropFilter: "blur(7px)",
        WebkitBackdropFilter: "blur(7px)",
      }}
      onClick={onClose}
    >
      {/* The message that opened this — kept sharp above the blur, so it's clear
          exactly which send these recipients belong to. */}
      <div className={`flex w-full max-w-md ${out ? "justify-end" : "justify-start"}`}>
        <div
          className="max-w-[82%] rounded-2xl px-3 py-2 text-sm shadow-lg"
          style={{
            background: out ? "var(--bubble-out)" : "var(--bubble-in)",
            color: "var(--fg)",
            borderTopLeftRadius: out ? 4 : undefined,
            borderTopRightRadius: out ? undefined : 4,
          }}
          dir="auto"
          onClick={(e) => e.stopPropagation()}
        >
          {preview || t("chat.noTextContent")}
        </div>
      </div>

      {/* The floating recipients card. */}
      <div
        className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{ background: "var(--chat-panel)", maxHeight: "70vh" }}
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
      >
        <div
          className="flex shrink-0 items-center justify-between px-4 py-3"
          style={{ borderBottom: "1px solid var(--border)" }}
        >
          <div className="min-w-0">
            <div className="text-base font-bold">{t("chat.recipientsTitle")}</div>
            <div className="text-[0.75rem]" style={{ color: "var(--muted)" }}>
              {t("chat.sentToOf", { received: received.length, total })}
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t("common.close")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:bg-black/10"
            style={{ color: "var(--muted)" }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-4 py-3">
          {received.length > 0 && (
            <section className="mb-4">
              <RecipientSectionPill
                icon={<Check className="h-3.5 w-3.5" />}
                label={t("chat.received")}
                count={received.length}
                tint="rgba(34,197,94,0.14)"
                color="#15803d"
              />
              <ul className="mt-1.5">
                {received.map((a) => (
                  <RecipientRow key={a} addr={a} name={nameOf(a)} />
                ))}
              </ul>
            </section>
          )}

          {excluded.length > 0 && (
            <section>
              <RecipientSectionPill
                icon={<EyeOff className="h-3.5 w-3.5" />}
                label={t("chat.notIncluded")}
                count={excluded.length}
                tint="var(--chat-bg)"
                color="var(--muted)"
              />
              <ul className="mt-1.5">
                {excluded.map((a) => (
                  <RecipientRow key={a} addr={a} name={nameOf(a)} dim />
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Tinted, rounded section label ("קיבלו · 2") that heads each recipient group.
function RecipientSectionPill({
  icon,
  label,
  count,
  tint,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  tint: string;
  color: string;
}) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.75rem] font-semibold"
      style={{ background: tint, color }}
    >
      {icon}
      {label}
      <span style={{ opacity: 0.7 }}>· {count}</span>
    </span>
  );
}

// One person in the recipients sheet — avatar + name + address. When `dim`, it's
// someone left off this message: faded, with a small eye-off badge on the avatar.
function RecipientRow({ addr, name, dim }: { addr: string; name: string; dim?: boolean }) {
  return (
    <li className="flex items-center gap-3 py-2" style={{ borderBottom: "1px solid var(--border)" }}>
      <div className="relative shrink-0" style={{ opacity: dim ? 0.55 : 1 }}>
        <Avatar name={name} color={avatarColor(addr)} email={addr} size={38} />
        {dim && (
          <span
            className="absolute -bottom-0.5 -left-0.5 flex h-4 w-4 items-center justify-center rounded-full"
            style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
          >
            <EyeOff className="h-2.5 w-2.5" style={{ color: "var(--muted)" }} />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1" style={{ opacity: dim ? 0.75 : 1 }}>
        <div className="truncate text-sm font-medium" dir="auto">
          {name}
        </div>
        {addr && (
          <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="ltr">
            {addr}
          </div>
        )}
      </div>
    </li>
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
  contact,
  onRename,
  onDelete,
  onClose,
}: {
  subject: string | null;
  isGroup: boolean;
  participants: AddressDTO[];
  lastMessage: MessageDTO | null;
  accountEmail: string;
  contact?: ContactDTO | null;
  onRename?: (name: string | null) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const { t } = usePrefs();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [renaming, setRenaming] = useState(false);
  return (
    <div
      className="m-backdrop fixed inset-0 z-50 flex flex-col"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={onClose}
    >
      <div
        className="m-sheet scroll-area mt-auto max-h-[85%] overflow-y-auto rounded-t-2xl"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
      >
        <div
          className="sticky top-0 flex items-center justify-between px-4 py-3"
          style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
        >
          <span className="font-semibold">{isGroup ? t("chat.groupDetailsTitle") : t("chat.detailsTitle")}</span>
          <button onClick={onClose} aria-label={t("common.close")}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-4 py-3">
          {/* The contact's editable display name — alias as headline, the real
              name kept beneath it. */}
          {!isGroup && contact && onRename && (
            <>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-xs" style={{ color: "var(--muted)" }}>
                  {t("rename.contactTitle")}
                </span>
                <button
                  onClick={() => setRenaming(true)}
                  className="flex items-center gap-1 text-xs font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {t("rename.contactAction")}
                </button>
              </div>
              <div className="text-sm font-medium" dir="auto">
                {contact.customName || contact.name}
              </div>
              {contact.customName && (
                <div className="text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
                  {t("rename.original")}: {contact.name}
                </div>
              )}
              <div className="mb-4" />
            </>
          )}

          <div className="text-xs" style={{ color: "var(--muted)" }}>
            {t("chat.subject")}
          </div>
          <div className="mb-4 text-sm font-medium" dir="auto">
            {subject?.trim() || t("common.noSubject")}
          </div>

          <div className="mb-1 text-xs" style={{ color: "var(--muted)" }}>
            {t("chat.participants", { count: participants.length + 1 })}
          </div>
          <ul>
            <PersonRow name={t("chat.you")} email={accountEmail} />
            {participants.map((p, i) => (
              <PersonRow
                key={p.address ?? i}
                name={displayNameFor(p.name, p.address ?? "")}
                email={p.address ?? ""}
              />
            ))}
          </ul>

          {lastMessage && <RecipientsSection message={lastMessage} />}

          {onDelete && (
            <button
              onClick={onDelete}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold active:scale-[0.99]"
              style={{ color: "#dc2626", border: "1px solid var(--border)", background: "var(--chat-bg)" }}
            >
              <Trash2 className="h-4 w-4" />
              {t("delete.topicTitle")}
            </button>
          )}
        </div>
      </div>

      {renaming && contact && onRename && (
        <RenameSheet
          title={t("rename.contactTitle")}
          original={contact.name}
          current={contact.customName}
          onSave={onRename}
          onClose={() => setRenaming(false)}
        />
      )}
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
  const t = useT();
  if (message.to.length === 0 && message.cc.length === 0) return null;
  return (
    <div className="mt-4 text-xs" style={{ color: "var(--muted)" }}>
      <div className="mb-1 font-semibold">{t("chat.lastRecipients")}</div>
      {message.to.length > 0 && (
        <div dir="auto">{t("chat.to")} <AddressList addrs={message.to} /></div>
      )}
      {message.cc.length > 0 && (
        <div dir="auto">{t("chat.cc")} <AddressList addrs={message.cc} /></div>
      )}
    </div>
  );
}

// One "referenced message" card — the shared visual for both a reply (pointing
// at a bubble in this thread) and an embedded quote/forward (pointing at a
// message from outside it). Accent bar + sender/label + a clamped snippet: the
// Telegram reply-quote look. Clickable — to jump to the source, or to expand it
// inline — with an optional trailing affordance (a chevron when it expands).
function RefCard({
  icon: Icon,
  title,
  subtitle,
  snippet,
  trailing,
  onClick,
  ariaLabel,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: React.ReactNode;
  // An emphasised middle line — the forwarded subject. Omitted for replies.
  subtitle?: string | null;
  snippet?: React.ReactNode;
  trailing?: React.ReactNode;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick();
            }
          : undefined
      }
      dir="auto"
      aria-label={ariaLabel}
      className="mb-1 flex w-full items-stretch gap-2 overflow-hidden rounded-md text-start transition-opacity active:opacity-80"
      style={{ background: "rgba(0,0,0,0.05)" }}
    >
      <span className="w-[3px] shrink-0" style={{ background: "var(--accent)" }} />
      <span className="min-w-0 flex-1 py-1">
        <span
          className="flex items-center gap-1 text-[0.6875rem] font-semibold"
          style={{ color: "var(--accent)" }}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span className="truncate">{title}</span>
        </span>
        {subtitle && (
          <span className="mt-0.5 line-clamp-1 text-[0.75rem] font-medium opacity-90" dir="auto">
            {subtitle}
          </span>
        )}
        {snippet && (
          <span className="mt-0.5 line-clamp-2 text-[0.75rem] opacity-70" dir="auto">
            {snippet}
          </span>
        )}
      </span>
      {trailing && <span className="flex shrink-0 items-center pe-1.5">{trailing}</span>}
    </button>
  );
}

// The expanded full quoted/forwarded content (HTML or plain) — shared by the
// prominent card and the quiet toggle.
function QuotedFull({ content, isHtml }: { content: string; isHtml: boolean }) {
  return isHtml ? (
    <HtmlBody
      html={content}
      className="email-html mt-1 border-s-2 ps-2 text-[0.8125rem] opacity-70"
      style={{ borderColor: "var(--border)" }}
    />
  ) : (
    <div
      className="mt-1 whitespace-pre-wrap break-words border-s-2 ps-2 text-[0.8125rem] opacity-70"
      style={{ borderColor: "var(--border)" }}
      dir="auto"
    >
      <LinkedText text={content} />
    </div>
  );
}

// The "smart" full view of an accumulated (recursive) quote: the reply history split
// into the individual messages it carries (newest first) — a readable, per-message
// list instead of a wall of nested ">"s. Long chains collapse to the most recent few,
// with "show earlier" for the deeper history. Each message shows its parsed sender and
// (for forwards) subject.
function QuoteChain({ messages }: { messages: QuoteMessageDTO[] }) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const INITIAL = 2;
  const shown = showAll ? messages : messages.slice(0, INITIAL);
  const hidden = messages.length - shown.length;
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      {shown.map((m, i) => {
        // The attribution's name extraction can leak date fragments ("2026 at 11:32 PM
        // Ori Halevi") when the localized date carried its own commas. A parsed author
        // with a digit in it is almost always that leak, so fall back to the generic
        // label rather than show junk.
        const author = m.author && !/\d/.test(m.author) ? m.author : null;
        return (
          <div key={i} className="border-s-2 ps-2" style={{ borderColor: "var(--accent)" }}>
            {(author || m.subject) && (
              <div
                className="text-[0.6875rem] font-semibold"
                style={{ color: "var(--accent)" }}
                dir="auto"
              >
                {author || t("chat.quotedMessage")}
                {m.subject && <span className="font-normal opacity-80"> · {m.subject}</span>}
              </div>
            )}
            {m.text && (
              <div
                className="whitespace-pre-wrap break-words text-[0.8125rem] leading-relaxed opacity-80"
                dir="auto"
              >
                <LinkedText text={m.text} />
              </div>
            )}
          </div>
        );
      })}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="self-start text-[0.6875rem] underline"
          style={{ color: "var(--muted)" }}
        >
          {t("chat.showEarlierInQuote", { count: hidden })}
        </button>
      )}
    </div>
  );
}

// The prominent "quoted source" card (above the body): who's quoted + a clean gist,
// expanding on tap to the SMART chain view (the whole recursive history as a readable
// list) — or the raw quoted block when we couldn't parse a chain. Same visual as the
// reply card — a forward/quote is just "a reply whose source lives outside this chat".
function QuotedCard({
  content,
  isHtml,
  preview,
  chain,
}: {
  content: string;
  isHtml: boolean;
  preview: QuotePreviewDTO;
  chain?: QuoteMessageDTO[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const isFwd = preview.kind === "forward";
  // A forward reads as "הועבר מ: <name>" (it's a true forward); a quote/reply as
  // "ציטוט מ: <name>". Fall back to the generic label only when no author parsed.
  const title = preview.author
    ? isFwd
      ? t("chat.forwardedFrom", { name: preview.author })
      : t("chat.quotedFrom", { name: preview.author })
    : isFwd
      ? t("chat.forwardedMessage")
      : t("chat.quotedMessage");
  return (
    <>
      <RefCard
        icon={isFwd ? CornerUpRight : CornerUpLeft}
        title={title}
        subtitle={isFwd ? preview.subject : null}
        snippet={preview.text || undefined}
        ariaLabel={open ? t("chat.collapseQuoted") : t("chat.expandQuoted")}
        trailing={
          open ? (
            <ChevronUp className="h-3.5 w-3.5 opacity-50" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 opacity-50" />
          )
        }
        onClick={() => setOpen((o) => !o)}
      />
      {open &&
        (chain && chain.length > 0 ? (
          <QuoteChain messages={chain} />
        ) : (
          <QuotedFull content={content} isHtml={isHtml} />
        ))}
    </>
  );
}

// The quiet quote (above the body): a Gmail-style "•••" for quoted content not worth
// a prominent card — the history of a message already on screen (the bubble above).
// FULLY REVERSIBLE across three levels: the "▽ ציטוט" chevron button expands ⇄
// collapses everything; while open it shows the preview card, whose own chevron
// toggles preview ⇄ full. Every step folds back — there's never a dead end. With no
// previewable gist (a bare signature) the open state is just the full quote.
function QuietQuote({
  content,
  isHtml,
  preview,
  chain,
}: {
  content: string;
  isHtml: boolean;
  preview: QuotePreviewDTO | null;
  chain: QuoteMessageDTO[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[0.6875rem] font-semibold leading-none"
        style={{ background: "rgba(0,0,0,0.08)", color: "var(--muted)" }}
        aria-label={open ? t("chat.hideQuoted") : t("chat.showQuoted")}
      >
        {/* A fold chevron instead of words: ▽ = "expand the quote", flipping to △
            when open = "collapse it". Text-first so RTL puts the chevron on the
            leading (left) edge of "ציטוט". */}
        {t("chat.quoteLabel")}
        <ChevronDown
          className="h-3 w-3 transition-transform"
          style={{ transform: open ? "rotate(180deg)" : undefined }}
          aria-hidden
        />
      </button>
      {open &&
        (preview ? (
          <QuotedCard content={content} isHtml={isHtml} preview={preview} chain={chain} />
        ) : chain.length > 0 ? (
          <QuoteChain messages={chain} />
        ) : (
          <QuotedFull content={content} isHtml={isHtml} />
        ))}
    </div>
  );
}

// "Unread starts here" — a full-width accent rule with a centered label, marking
// the first message the user hadn't read on open. data-unread-line is the scroll
// anchor the open effect lands on.
function UnreadDivider({ label }: { label: string }) {
  return (
    <div data-unread-line="1" className="my-2 flex items-center gap-2">
      <span className="h-px flex-1" style={{ background: "var(--accent)", opacity: 0.4 }} />
      <span
        className="rounded-full px-3 py-1 text-[0.6875rem] font-medium shadow-sm"
        style={{ background: "var(--chat-panel)", color: "var(--accent)" }}
      >
        {label}
      </span>
      <span className="h-px flex-1" style={{ background: "var(--accent)", opacity: 0.4 }} />
    </div>
  );
}

function DaySeparator({ ms }: { ms: number }) {
  return (
    <div className="my-3 flex justify-center">
      <span
        className="rounded-full px-3 py-1 text-[0.6875rem] font-medium shadow-sm"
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
  showQuoteCard,
  onJumpTo,
  inGroup,
  showSender,
  onReply,
  onToggleFlag,
  onRsvp,
  askReceipt,
  onSendReceipt,
  onRetry,
  awaitingUndo,
  undoLeft,
  undoTotal,
  onSendNow,
  onUndo,
  onActionMouseDown,
  selectionMode,
  selected,
  onToggleSelect,
  onEnterSelect,
  onPressSelect,
  onCopyOne,
  onForwardOne,
  onDeleteOne,
}: {
  message: MessageDTO;
  parent?: MessageDTO;
  // Whether the body-quote earns a prominent card (a distinct external source),
  // vs. staying behind the quiet "•••" (reply history / a bare signature).
  showQuoteCard?: boolean;
  // Jump the timeline to a message by id — wired to the reply card.
  onJumpTo?: (messageId: string) => void;
  accountEmail: string;
  // In a group, incoming bubbles carry a small sender avatar on their leading
  // edge (1:1 chats don't — the header already shows who you're talking to).
  inGroup?: boolean;
  showSender?: boolean;
  onReply: () => void;
  onToggleFlag: () => void;
  onRsvp: (status: "accepted" | "declined" | "tentative") => void;
  // This incoming message asked us for a read receipt and the user opted into
  // "ask" mode → offer a one-tap "confirm read" affordance (sends our own MDN).
  askReceipt?: boolean;
  onSendReceipt?: () => void;
  onRetry: () => void;
  // While this bubble is the one being held in the undo-send window: the live
  // seconds left (and the total, for the draining ring) plus the two escape
  // hatches — fire it now, or pull it back into the composer.
  awaitingUndo?: boolean;
  undoLeft?: number;
  undoTotal?: number;
  onSendNow?: () => void;
  onUndo?: () => void;
  // Keep the undo / send-now taps neutral toward the on-screen keyboard (hold the
  // composer focus only while the keyboard is up) — supplied by the parent.
  onActionMouseDown?: (e: React.MouseEvent) => void;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onEnterSelect: () => void;
  /** The long press itself: act on this message, then keep painting. */
  onPressSelect: () => void;
  // Desktop right-click / ⋮ menu actions on a single bubble. Copy formats the
  // one message directly; forward/delete seed the selection then open the
  // existing sheet/dialog (which read the selection). All no-ops on touch paths.
  onCopyOne: () => void;
  onForwardOne: () => void;
  onDeleteOne: () => void;
}) {
  const t = useT();
  const out = message.direction === "out";
  // The snippet stands in for a body that hasn't been fetched yet (perceived
  // perf). But when the body IS loaded and parsed to nothing because it's
  // entirely a quote/forward, there's no real text — and the snippet still holds
  // the raw forwarded header. Suppress it then, so the content shows only inside
  // the "ציטוט מ:" card instead of being duplicated as the bubble body.
  const text = message.bodyText?.trim() || (message.quoted ? "" : message.snippet) || "";
  const empty = !message.hasBody && !message.snippet && !message.bodyHtml;
  const senderColor = avatarColor(message.fromEmail || message.fromName || "");
  // An optimistic bubble (still "sending" or "failed") — its actions (reply,
  // flag) target a row the server hasn't acknowledged, so we hide them
  // until it settles into a real message.
  const pending = !!message.sendState;
  // Unfurl a shared link — only for plain-text messages, to avoid previewing the
  // first tracking/unsubscribe link buried in an HTML newsletter.
  const linkUrl = message.bodyHtml ? null : firstUrl(text);

  // Expand a bounced message's parsed failure reason on tap (no hover on touch).
  const [bounceOpen, setBounceOpen] = useState(false);

  // Desktop right-click / "⋮ more" action menu, anchored to the ⋮ button.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);
  // A touch long-press raises a synthetic `contextmenu`; remember the last touch
  // so we can tell that apart from a genuine mouse right-click and not pop the
  // menu mid-long-press (which is already entering selection mode).
  const lastTouchRef = useRef(0);

  // Touch gestures (Telegram/WhatsApp-style):
  //  · long-press        → enter selection mode (select this bubble)
  //  · horizontal swipe  → reply
  // While already selecting, a short tap toggles this bubble.
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchRef = useRef<{ x: number; y: number; mode: "none" | "swipe" | "scroll" } | null>(
    null,
  );
  const swipeXRef = useRef(0);
  // Swallow the click the browser synthesizes after a long-press or a swipe, so
  // it doesn't immediately toggle the selection back off / follow a link.
  const suppressClickRef = useRef(false);
  const [swipeX, setSwipeX] = useState(0);
  const [swiping, setSwiping] = useState(false);

  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };
  // The pointer stream is the one that always finishes.
  //
  // When the WebView claims a gesture for itself it fires `pointercancel` —
  // but, at least on this engine, no `touchcancel`. A bubble mid-swipe would
  // then sit stranded with no finger left to free it (measured: one touchstart,
  // one touchmove, and nothing more). So the end of a gesture is taken from
  // whichever stream reports it first, and the touch handlers below are left to
  // do the actual tracking.
  // ── The gesture, driven by POINTER events ─────────────────────────────────
  //
  // Touch events are not delivered reliably here. Measured on the device: a
  // swipe that begins on the body of a message produces exactly one touchstart
  // and one touchmove, and then nothing — no touchend, no touchcancel — because
  // the WebView decides the finger is its own (the mail's paper canvas is
  // horizontally scrollable, and its own text selection is waiting on the same
  // pixels). The bubble was left stranded mid-swipe with no event left to free
  // it, which is exactly what it looked like.
  //
  // The POINTER stream survives all of that: it finishes with pointerup, or
  // says so with pointercancel. So the gesture reads pointers, and move/up/
  // cancel are listened for on the WINDOW — the original target can be
  // re-rendered, detached or claimed, and the gesture still ends.
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);
  // Selection mode can be entered BY this very gesture (the long press below),
  // and the pointer handlers are closed over the value it had when the finger
  // went down — so a drag that began as a plain touch went on arming
  // swipe-to-reply while the finger was in fact painting a selection. A ref is
  // read as it is now.
  const selModeRef = useRef(selectionMode);
  selModeRef.current = selectionMode;

  const resetSwipe = () => {
    swipeXRef.current = 0;
    setSwiping(false);
    setSwipeX(0);
  };

  /** The gesture was taken away rather than completed: no reply. */
  const abortGesture = () => {
    release.current?.();
    cancelPress();
    touchRef.current = null;
    resetSwipe();
  };

  const finishGesture = () => {
    release.current?.();
    cancelPress();
    lastTouchRef.current = Date.now();
    const start = touchRef.current;
    touchRef.current = null;
    if (start?.mode === "swipe") {
      if (swipeXRef.current >= SWIPE_TRIGGER && !selModeRef.current) onReply();
      suppressClickRef.current = true;
    }
    resetSwipe();
  };

  const trackPointer = (id: number) => {
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      const startPoint = touchRef.current;
      if (!startPoint) return;
      const dx = e.clientX - startPoint.x;
      const dy = e.clientY - startPoint.y;
      if (startPoint.mode === "none" && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        cancelPress(); // any travel cancels the long-press
        startPoint.mode = Math.abs(dx) > Math.abs(dy) ? "swipe" : "scroll";
      }
      if (startPoint.mode === "swipe" && !selModeRef.current) {
        // Only a swipe in the conventional (rightward) direction arms reply, so
        // scrolling wide content the other way never pops a stray reply chip.
        const clamped = Math.max(0, Math.min(90, dx));
        swipeXRef.current = clamped;
        setSwiping(true);
        setSwipeX(clamped);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      finishGesture();
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      abortGesture();
    };
    // A second finger is a pinch (the rich-mail bubble reads it as "open this
    // properly"), never a swipe — so the swipe gives way rather than tracking
    // one finger of it.
    const onExtra = (e: PointerEvent) => {
      if (e.pointerId !== id && e.pointerType === "touch") abortGesture();
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("pointerdown", onExtra, true);
    release.current = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("pointerdown", onExtra, true);
      release.current = null;
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // Mouse and pen keep their own affordances (hover actions, right-click);
    // this gesture is the touch one.
    if (pending || e.pointerType !== "touch") return;
    release.current?.();
    lastTouchRef.current = Date.now();
    // A fresh gesture. A swipe or long-press usually ends WITHOUT a synthesized
    // click, so the suppress flag it armed would otherwise linger and eat the next
    // genuine tap — typically on a link, which then silently did nothing.
    suppressClickRef.current = false;
    touchRef.current = { x: e.clientX, y: e.clientY, mode: "none" };
    trackPointer(e.pointerId);
    // The press arms IN selection mode as well: holding a message that is
    // already picked is how the CLEARING stroke starts, and holding one that
    // is not adds it and carries on from there. Outside selection mode it is
    // still the press that arms the mode in the first place.
    pressTimer.current = setTimeout(() => {
      // If the long-press already produced a text selection, the user is
      // selecting text (common in an email app) — defer to that rather than
      // hijacking into multi-select (and don't wipe their selection). A
      // long-press on the row's empty space, where no text gets selected,
      // still enters selection mode. In selection mode the bubble's text is
      // not selectable at all, so there is nothing there to defer to.
      if (!selModeRef.current) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      }
      suppressClickRef.current = true;
      onPressSelect();
    }, 500);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (selectionMode) {
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      if (!pending) onToggleSelect();
    }
  };
  // Mouse right-click → the action menu. Ignore the synthetic contextmenu a touch
  // long-press fires (it's already opening selection mode), and stay out of the
  // way while selecting / for in-flight bubbles.
  const onContextMenu = (e: React.MouseEvent) => {
    if (pending || selectionMode) return;
    if (Date.now() - lastTouchRef.current < 1200) return;
    e.preventDefault();
    setMenuOpen(true);
  };

  // Saving the mail itself, rather than a picture of it: a .eml is the message
  // exactly as it arrived, and it opens in any mail client. Only offered when we
  // know where it lives in IMAP — a message still being sent has no copy to
  // fetch yet.
  // uid 0 means "no coordinates" — a sent copy the app mirrored locally before
  // the provider filed it. IMAP uids start at 1, and relay-raw rejects 0, so
  // offering the export there is offering a button that always fails.
  const canExport = !!message.mailbox && !!message.imapUid && message.imapUid > 0;
  const exportEml = async () => {
    const id = toastPending(t("chat.exporting"));
    const ok = await saveEml(message.mailbox!, message.imapUid!, message.subject).catch(
      () => false,
    );
    resolveToast(id, ok ? "success" : "warning", t(ok ? "file.saved" : "chat.exportFailed"));
  };

  // The action menu's items — same set as the long-press selection bar, reusing
  // the parent's handlers.
  const menuItems: ContextMenuItem[] = [
    { label: t("chat.reply"), icon: <CornerUpLeft className="h-4 w-4" />, onClick: onReply },
    {
      label: message.flagged ? t("chat.unstar") : t("chat.star"),
      icon: <Star className="h-4 w-4" />,
      onClick: onToggleFlag,
    },
    { label: t("chat.forward"), icon: <Share2 className="h-4 w-4" />, onClick: onForwardOne },
    { label: t("chat.copy"), icon: <Copy className="h-4 w-4" />, onClick: onCopyOne },
    ...(canExport
      ? [
          {
            label: t("chat.saveEml"),
            icon: <FileDown className="h-4 w-4" />,
            onClick: () => void exportEml(),
          },
        ]
      : []),
    { label: t("chat.select"), icon: <Check className="h-4 w-4" />, onClick: onEnterSelect },
    { label: t("chat.delete"), icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: onDeleteOne },
  ];

  // In RTL, the sender's own messages sit on the left (justify-end), the other
  // party's on the right (justify-start) — matching WhatsApp/Telegram Hebrew.
  // The gestures live on this full-width row (not the bubble) so a long-press,
  // swipe-to-reply, or selection tap registers anywhere across the row — the
  // empty space beside the bubble included — not just on the bubble itself.
  return (
    <div
      className={`relative flex items-start gap-1.5 ${out ? "justify-end" : "justify-start"}`}
      dir="rtl"
      data-select-id={message.id}
      // Vertical scrolling stays the browser's; the horizontal axis is ours.
      // Without this it keeps the right to claim a sideways drag mid-way —
      // which is the other half of why a swipe could end up stranded.
      style={{ touchAction: "pan-y" }}
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
      onContextMenu={onContextMenu}
    >
      <ContextMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorRef={menuAnchorRef}
        items={menuItems}
      />
      {/* In a group, an incoming bubble carries its sender's avatar on the outer
          (leading) edge, top-aligned with the name label — but only once per run,
          like WhatsApp/Telegram. Continuation bubbles reserve the same width so
          the whole run stays aligned. Outgoing bubbles and 1:1s get neither. */}
      {inGroup &&
        !out &&
        (showSender ? (
          <Avatar
            name={message.fromName?.trim() || message.fromEmail || "?"}
            color={senderColor}
            email={message.fromEmail ?? undefined}
            size={MSG_AVATAR_SIZE}
          />
        ) : (
          <div className="shrink-0" style={{ width: MSG_AVATAR_SIZE }} aria-hidden />
        ))}
      {/* Reply hint revealed at the trailing edge as the bubble is dragged right
          (the single reply direction); position tracks the physical drag, not the
          text direction, so it's correct in both LTR and RTL. */}
      {swipeX > 0 && (
        <div
          className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2 items-center"
          style={{ opacity: Math.min(1, swipeX / SWIPE_TRIGGER) }}
        >
          <CornerUpLeft className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </div>
      )}
      <div
        className={`group relative max-w-[min(85%,34rem)] rounded-lg px-2.5 py-1.5 shadow-sm ${
          selectionMode ? "cursor-pointer" : ""
        }`}
        style={{
          background: out ? "var(--bubble-out)" : "var(--bubble-in)",
          borderTopRightRadius: out ? undefined : 2,
          borderTopLeftRadius: out ? 2 : undefined,
          // Dim while genuinely in flight, but keep the held bubble at full
          // strength — its countdown control needs to read as live and tappable.
          opacity: message.sendState === "sending" && !awaitingUndo ? 0.75 : 1,
          transform: swipeX ? `translateX(${swipeX}px)` : undefined,
          transition: swiping ? "none" : "transform .18s ease-out",
          outline: selected ? "2px solid var(--accent)" : undefined,
          outlineOffset: 2,
          // In selection mode a tap selects the MESSAGE — don't also let the
          // browser highlight the text. Outside it, text stays selectable.
          userSelect: selectionMode ? "none" : undefined,
          WebkitUserSelect: selectionMode ? "none" : undefined,
        }}
      >
        {selectionMode && (
          <span
            className="absolute z-10 flex h-5 w-5 items-center justify-center rounded-full shadow"
            style={{
              top: -6,
              ...(out ? { left: -6 } : { right: -6 }),
              border: selected ? "none" : "2px solid var(--border)",
              background: selected ? "var(--accent)" : "var(--chat-panel)",
            }}
          >
            {selected && <Check className="h-3 w-3 text-white" />}
          </span>
        )}
        {showSender && !out && (
          <div
            className="mb-0.5 text-[0.75rem] font-semibold leading-tight"
            style={{ color: senderColor }}
            dir="auto"
          >
            <ContactTooltip email={message.fromEmail} name={message.fromName}>
              {message.fromName?.trim() || message.fromEmail}
            </ContactTooltip>
          </div>
        )}

        {parent && (
          <RefCard
            icon={CornerUpLeft}
            title={parent.direction === "out" ? t("chat.you") : parent.fromName || parent.fromEmail}
            snippet={parent.snippet || parent.bodyText?.slice(0, 100) || parent.subject || ""}
            ariaLabel={t("chat.jumpToMessage")}
            onClick={onJumpTo ? () => onJumpTo(parent.id) : undefined}
          />
        )}

        {showQuoteCard && message.quoted && message.quotedPreview && (
          <QuotedCard
            content={message.quoted}
            isHtml={message.quotedHtml}
            preview={message.quotedPreview}
            chain={message.quoteChain}
          />
        )}

        {/* The quiet quote (fold/unfold), ABOVE the body like the reply/quote cards.
            Principle: never hide that the body carries a quote — kept even when the
            quoted text is the bubble directly above, AND kept even when a reply card
            (`parent`) is present, so the folded quote is always reachable. Fully
            reversible: ▽ ציטוט ⇄ preview ⇄ full (the chevron button collapses
            everything; the card toggles preview↔full inside it). */}
        {message.quoted && !showQuoteCard && (
          <QuietQuote
            content={message.quoted}
            isHtml={message.quotedHtml}
            preview={message.quotedPreview}
            chain={message.quoteChain}
          />
        )}

        {message.otp && <OtpChip code={message.otp} />}

        {message.calendar && (
          <RsvpCard cal={message.calendar} rsvpStatus={message.rsvpStatus} onRsvp={onRsvp} />
        )}

        {message.tracking && <TrackingCard t={message.tracking} />}

        {message.amount && <ReceiptChip amount={message.amount} />}

        {empty ? (
          <BodySkeleton />
        ) : message.bodyHtml ? (
          <HtmlBody
            html={message.bodyHtml}
            messageId={message.id}
            subject={message.subject}
            mailbox={message.mailbox}
            imapUid={message.imapUid}
          />
        ) : (
          <div className="whitespace-pre-wrap break-words text-[1rem] leading-relaxed" dir="auto">
            <LinkedText text={text} />
          </div>
        )}

        {linkUrl && <LinkPreview url={linkUrl} />}

        {message.attachments.length > 0 &&
          (() => {
            const images = message.attachments.filter((a) =>
              a.contentType.toLowerCase().startsWith("image/"),
            );
            const rest = message.attachments.filter(
              (a) => !a.contentType.toLowerCase().startsWith("image/"),
            );
            // 2+ images cluster into a compact grid (WhatsApp-style); a lone image
            // keeps its full bounded preview.
            const grid = images.length > 1;
            return (
              <div className="mt-1 flex flex-col gap-1">
                {message.attachments.length > 1 && (
                  <DownloadAllButton
                    attachments={message.attachments}
                    messageId={message.id}
                  />
                )}
                {images.length > 0 &&
                  (() => {
                    // Cap a busy grid at 4 cells; the 4th shows "+N" for the rest,
                    // which the gallery still reaches by swiping.
                    const MAX_CELLS = 4;
                    const shown = grid && images.length > MAX_CELLS ? images.slice(0, MAX_CELLS) : images;
                    const hidden = images.length - shown.length;
                    return (
                      <div className={grid ? "flex flex-wrap gap-1" : ""}>
                        {shown.map((a, i) => (
                          <ImagePreview
                            key={a.index}
                            att={a}
                            messageId={message.id}
                            compact={grid}
                            siblings={images}
                            overlayCount={i === shown.length - 1 ? hidden : 0}
                          />
                        ))}
                      </div>
                    );
                  })()}
                {rest.map((a) =>
                  a.contentType.toLowerCase().startsWith("audio/") ? (
                    <AudioPlayer key={a.index} att={a} messageId={message.id} />
                  ) : (
                    <AttachmentChip key={a.index} att={a} messageId={message.id} />
                  ),
                )}
              </div>
            );
          })()}

        {/* The sender asked for a read receipt and the user opted into "ask" mode:
            a one-tap confirm. Sending an MDN reveals that you read it, so it's
            never automatic — this button IS the consent. */}
        {askReceipt && (
          <div className="mt-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSendReceipt?.();
              }}
              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[0.7rem] font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--accent)" }}
            >
              <Check className="h-3.5 w-3.5" /> {t("chat.confirmRead")}
            </button>
          </div>
        )}

        <div className="mt-0.5 flex items-center justify-end gap-1.5">
          {!pending && !selectionMode && (
            <button
              ref={menuAnchorRef}
              onClick={() => setMenuOpen((v) => !v)}
              aria-label={t("chat.more")}
              title={t("chat.more")}
              className="hover-actions -m-1 flex items-center p-1 transition-opacity"
            >
              <MoreVertical className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
            </button>
          )}
          {!pending && !selectionMode && (
            <button
              onClick={onToggleFlag}
              aria-label={message.flagged ? t("chat.unstar") : t("chat.star")}
              title={message.flagged ? t("chat.unstar") : t("chat.star")}
              className={`-m-1 p-1 ${message.flagged ? "" : "hover-actions transition-opacity"}`}
            >
              <Star
                className="h-3.5 w-3.5"
                style={{ color: message.flagged ? "#f5b301" : "var(--muted)" }}
                fill={message.flagged ? "#f5b301" : "none"}
              />
            </button>
          )}
          {/* Before the body is fetched we only know there's an attachment, not
              its details — show a hint paperclip until the chips arrive. */}
          {message.hasAttachments && message.attachments.length === 0 && (
            <Paperclip className="h-3 w-3" style={{ color: "var(--muted)" }} />
          )}
          {!out && message.verified && (
            <span className="flex items-center" title={t("chat.verified")}>
              <ShieldCheck
                className="h-3.5 w-3.5"
                style={{ color: "#16a34a" }}
                aria-label={t("chat.verified")}
              />
            </span>
          )}
          {/* Held in the undo window: the countdown rides on the bubble itself —
              a draining ring counts the seconds down, with "send now" (primary)
              and a quiet "undo" beside it. Deliberately wordy + tappable so a
              non-technical user plainly sees the message is still cancellable. */}
          {awaitingUndo ? (
            <div className="flex items-center gap-2">
              {/* type=button + a keyboard-neutral mousedown so a tap never changes
                  the on-screen keyboard: it holds the composer focus only while the
                  keyboard is up (stays up), and never re-pops it open when it's down
                  — unlike the old banner that blurred (and the old always-prevent
                  handler that re-opened the keyboard off the still-focused editor). */}
              <button
                type="button"
                onMouseDown={onActionMouseDown}
                onClick={onUndo}
                className="flex items-center gap-1 text-[0.7rem] font-medium active:scale-95"
                style={{ color: "var(--muted)" }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> {t("chat.undo")}
              </button>
              <button
                type="button"
                onMouseDown={onActionMouseDown}
                onClick={onSendNow}
                className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[0.7rem] font-semibold text-white shadow-sm active:scale-95"
                style={{ background: "var(--accent)" }}
              >
                <Send className="h-3.5 w-3.5" /> {t("chat.sendNow")}
              </button>
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-[background] duration-300"
                style={{
                  background: `conic-gradient(var(--accent) ${
                    undoTotal && undoLeft ? (undoLeft / undoTotal) * 360 : 0
                  }deg, rgba(0,0,0,0.15) 0deg)`,
                }}
                title={t("chat.sendingTitle")}
                aria-label={t("chat.sendingIn", { n: undoLeft ?? 0 })}
              >
                <span
                  className="flex h-[18px] w-[18px] items-center justify-center rounded-full text-[0.7rem] font-bold tabular-nums"
                  style={{ background: "var(--bubble-out)", color: "var(--accent)" }}
                >
                  {undoLeft}
                </span>
              </span>
            </div>
          ) : message.sendState === "sending" ? (
            <span
              className="flex items-center text-[0.625rem]"
              style={{ color: "var(--muted)" }}
              title={t("chat.sendingTitle")}
              aria-label={t("chat.sendingTitle")}
            >
              <Clock className="h-3 w-3" />
            </span>
          ) : message.sendState === "failed" ? (
            <button
              onClick={onRetry}
              className="flex items-center gap-0.5 text-[0.625rem] font-semibold"
              style={{ color: "#dc2626" }}
              title={t("chat.sendFailedRetry")}
            >
              <AlertCircle className="h-3 w-3" /> {t("chat.retry")}
            </button>
          ) : out && message.bounced ? (
            // A bounce (DSN) said this never reached its recipient — an honest,
            // server-confirmed failure (not the optimistic "failed" retry state).
            // Tap to reveal the parsed reason (e.g. "user unknown"), when we have it.
            <button
              type="button"
              onClick={
                message.bounceReason
                  ? (e) => {
                      e.stopPropagation();
                      setBounceOpen((v) => !v);
                    }
                  : undefined
              }
              className="flex items-start gap-0.5 text-start text-[0.625rem] font-semibold"
              style={{ color: "#dc2626" }}
              title={message.bounceReason || t("chat.notDeliveredTitle")}
              aria-label={message.bounceReason || t("chat.notDelivered")}
            >
              <AlertCircle className="mt-[1px] h-3 w-3 shrink-0" />
              <span className={bounceOpen ? "" : "max-w-[160px] truncate"}>
                {message.bounceReason && bounceOpen
                  ? message.bounceReason
                  : t("chat.notDelivered")}
              </span>
            </button>
          ) : (
            <span
              className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[0.625rem]"
              style={{ color: "var(--muted)" }}
            >
              {formatTime(message.date)}
              {/* Read receipts (MDN): a settled outgoing message shows a single ✓
                  ("sent"); once the recipient's client confirms it, a blue ✓✓
                  ("read", with the time). Incoming bubbles carry no tick. */}
              {out &&
                (message.readReceiptAt ? (
                  <CheckCheck
                    className="h-3.5 w-3.5"
                    style={{ color: "var(--accent)" }}
                    aria-label={t("chat.readAt", { time: formatTime(message.readReceiptAt) })}
                  />
                ) : (
                  <Check
                    className="h-3.5 w-3.5"
                    aria-label={t("chat.sent")}
                  />
                ))}
              {/* Partial delivery: a DSN bounced for SOME address (a typo / fabricated
                  recipient with a dead domain), but the message still reached everyone
                  else — so a ✓ stands and this amber caveat names who missed it, rather
                  than the alarming red "not delivered" that's only for a full failure. */}
              {out && message.bouncedRecipients && message.bouncedRecipients.length > 0 && (
                <span
                  className="flex items-center gap-0.5 font-medium"
                  style={{ color: "#d97706" }}
                  title={t("chat.notReachedTitle")}
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  {t("chat.notReached", { addrs: message.bouncedRecipients.join(", ") })}
                </span>
              )}
            </span>
          )}
        </div>

        {/* No little reply button on every bubble. Replying is a swipe (and a
            long-press, and the message menu) — three ways already, none of
            which cost a permanent 12px mark on every message in the chat. */}
      </div>
    </div>
  );
}

// The top bar shown while selecting messages — replaces the chat header.
function SelectionBar({
  count,
  canReply,
  onCancel,
  onCopy,
  onReply,
  onStar,
  onForward,
  onDelete,
}: {
  count: number;
  canReply: boolean;
  onCancel: () => void;
  onCopy: () => void;
  onReply: () => void;
  onStar: () => void;
  onForward: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const IconBtn = ({
    label,
    onClick,
    children,
  }: {
    label: string;
    onClick: () => void;
    children: React.ReactNode;
  }) => (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
    >
      {children}
    </button>
  );
  return (
    <div
      className="flex items-center gap-1 px-2 py-2"
      style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      dir="rtl"
    >
      <IconBtn label={t("chat.cancelSelection")} onClick={onCancel}>
        <X className="h-5 w-5" />
      </IconBtn>
      <span className="flex-1 ps-1 text-sm font-semibold tabular-nums">{t("chat.selectedCount", { count })}</span>
      <IconBtn label={t("chat.copy")} onClick={onCopy}>
        <Copy className="h-5 w-5" />
      </IconBtn>
      {canReply && (
        <IconBtn label={t("chat.reply")} onClick={onReply}>
          <CornerUpLeft className="h-5 w-5" />
        </IconBtn>
      )}
      <IconBtn label={t("chat.star")} onClick={onStar}>
        <Star className="h-5 w-5" />
      </IconBtn>
      <IconBtn label={t("chat.forward")} onClick={onForward}>
        <Share2 className="h-5 w-5" />
      </IconBtn>
      <IconBtn label={t("chat.delete")} onClick={onDelete}>
        <Trash2 className="h-5 w-5" style={{ color: "#dc2626" }} />
      </IconBtn>
    </div>
  );
}

// Confirm "delete for me" — makes the email truth explicit: this only removes
// the message from YOUR mailbox; the other side still has their copy.
function DeleteConfirm({
  count,
  onCancel,
  onConfirm,
}: {
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const { closing, requestClose: cancel } = useAnimatedClose(onCancel);
  useOnEscape(cancel);
  useBackClose(cancel);
  return (
    <div
      className="m-backdrop fixed inset-0 z-[60] flex items-center justify-center p-6"
      style={{ background: "rgba(0,0,0,0.45)" }}
      onClick={cancel}
      data-closing={closing || undefined}
    >
      <div
        className="m-pop w-full max-w-xs rounded-2xl p-4"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
      >
        <div className="mb-2 flex items-center gap-2">
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
            style={{ background: "#fee2e2" }}
          >
            <AlertTriangle className="h-5 w-5" style={{ color: "#dc2626" }} />
          </span>
          <span className="text-base font-semibold">
            {count > 1 ? t("chat.deleteMany", { count }) : t("chat.deleteOne")}
          </span>
        </div>
        <p className="mb-1 text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("chat.deleteForMeOnly")} <span className="font-semibold">{t("chat.deleteForMeOnlyEmph")}</span> {t("chat.deleteForMeOnlyTail")}
        </p>
        <p className="mb-4 text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("chat.deleteNotOther1")} <span className="font-semibold">{t("chat.deleteNotOtherEmph")}</span> {t("chat.deleteNotOther2")}
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={cancel}
            className="rounded-full px-4 py-1.5 text-sm font-medium"
            style={{ background: "var(--chat-header)" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={onConfirm}
            className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white"
            style={{ background: "#dc2626" }}
          >
            <Trash2 className="h-4 w-4" />
            {t("chat.deleteCta")}
          </button>
        </div>
      </div>
    </div>
  );
}


// Forward selected messages — into an EXISTING topic of a contact, a NEW topic
// with them, or a brand-new conversation to a typed address. Email's native
// modes only: "inline" (Fwd with attribution + files), "plain" (content only,
// no credit — an honest new message), "eml" (the raw original attached).
function ForwardSheet({
  messageIds,
  preview,
  asReply = false,
  onClose,
  onDone,
}: {
  messageIds: string[];
  // A tiny glimpse of what's being forwarded, for the chip in the target chat.
  preview: { sourceName: string | null; snippet: string | null };
  // Opened from a reply ("reply in another chat"): same mechanism, but the picker
  // reads "הגב ב…" instead of "העבר אל…".
  asReply?: boolean;
  onClose: () => void;
  onDone: (dest: { threadId: string; contactId: string }) => void;
}) {
  const t = useT();
  // Follow the UI language instead of forcing RTL — in English the mode pills,
  // hints, and contact rows should read left-to-right.
  const dir = useLocale() === "he" ? "rtl" : "ltr";
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);
  const [q, setQ] = useState("");
  // The forward mode defaults to "inline" (with attribution). Picking a destination
  // no longer chooses the mode here — it's refined after landing, in the chip's
  // options popover ("הסתר שם שולח" / "כקובץ מקור"). Kept as state so stageForward/
  // stageDraft have a value to carry.
  const [mode] = useState<"inline" | "plain" | "eml">("inline");
  // Step 2: a chosen contact whose existing topics we pick among.
  const [picked, setPicked] = useState<ContactDTO | null>(null);
  const [threads, setThreads] = useState<ThreadDTO[] | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .contacts()
      .then((r) => alive && setContacts(r.contacts))
      .catch(() => {});
    // Group conversations are forwardable targets too (forward by threadId fans out
    // to all the thread's participants) — load them alongside the 1:1 contacts.
    api
      .groups()
      .then((r) => alive && setGroups(r.groups))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Load the chosen contact's topics for the second step.
  useEffect(() => {
    if (!picked) {
      setThreads(null);
      return;
    }
    let alive = true;
    api
      .threads(picked.id)
      .then((r) => alive && setThreads(r.threads))
      .catch(() => alive && setThreads([]));
    return () => {
      alive = false;
    };
  }, [picked]);

  const ql = q.trim().toLowerCase();
  const filtered = useMemo(
    () => contacts.filter((c) => contactMatchesQuery(c, ql)),
    [contacts, ql],
  );
  const filteredGroups = useMemo(
    () => groups.filter((g) => groupMatchesQuery(g, ql)),
    [groups, ql],
  );
  const manualEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(q.trim()) ? q.trim().toLowerCase() : null;
  const emailGuesses = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (e: string) => {
      const l = e.toLowerCase();
      if (!seen.has(l)) {
        seen.add(l);
        out.push(l);
      }
    };
    if (manualEmail) add(manualEmail);
    for (const g of emailDomainSuggestions(q)) add(g);
    return out;
  }, [q, manualEmail]);

  // Forwarding into an EXISTING chat: don't send yet. Stash the forward and
  // navigate into the target, where it surfaces as a chip above the composer so
  // the user can add their own words first (Telegram-style, email-native: one
  // message = note + forwarded block).
  function stageForward(threadId: string, contactId: string) {
    setPendingForward({
      messageIds,
      mode,
      threadId,
      contactId,
      sourceName: preview.sourceName,
      snippet: preview.snippet,
      count: messageIds.length,
    });
    onDone({ threadId, contactId });
  }

  // Forwarding into a BRAND-NEW conversation (new topic with a contact, or a typed
  // address): "create & enter" — stash the forward against the draft sentinel and
  // navigate into a draft chat where the user adds their note; send() then creates
  // the real conversation. `draftContactId` is the real contact id (new topic) or
  // "new" (no contact yet for a raw address).
  function stageDraft(
    to: { address: string; name: string | null }[],
    title: string,
    draftContactId: string,
  ) {
    setPendingForward({
      messageIds,
      mode,
      threadId: DRAFT_THREAD_ID,
      contactId: draftContactId,
      sourceName: preview.sourceName,
      snippet: preview.snippet,
      count: messageIds.length,
      draftTo: to,
      draftTitle: title,
    });
    onDone({ threadId: DRAFT_THREAD_ID, contactId: draftContactId });
  }

  return (
    <BottomSheet
      onClose={onClose}
      tall
      title={
        picked ? (
          t(asReply ? "chat.replyToName" : "chat.forwardTo", { name: picked.name })
        ) : (
          <div>
            <div className="text-xl">
              {t(asReply ? "chat.replyInTitle" : "chat.forwardToTitle")}
            </div>
            {(preview.snippet || preview.sourceName) && (
              <div
                className="truncate text-xs font-normal"
                style={{ color: "var(--muted)" }}
                dir="auto"
              >
                {messageIds.length > 1
                  ? t("chat.forwardN", { count: messageIds.length })
                  : preview.snippet || preview.sourceName}
              </div>
            )}
          </div>
        )
      }
    >
      <div dir={dir}>
        {picked ? (
          // Step 2 — pick which existing topic to forward into, or start a new one.
          <div className="pb-2">
            <button
              onClick={() => setPicked(null)}
              className="flex items-center gap-1 px-4 pb-2 text-[0.75rem] font-medium"
              style={{ color: "var(--accent)" }}
            >
              <CornerUpLeft className="h-4 w-4" /> {t("chat.backToContacts")}
            </button>
            <SheetRow
              icon={<Send className="h-5 w-5" />}
              label={t("chat.newTopic")}
              sub={picked.email}
              onClick={() =>
                stageDraft([{ address: picked.email, name: picked.name }], picked.name, picked.id)
              }
            />
            {threads === null ? (
              <div className="flex justify-center py-4" style={{ color: "var(--muted)" }}>
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : threads.length === 0 ? (
              <div className="px-4 py-3 text-center text-[0.75rem]" style={{ color: "var(--muted)" }}>
                {t("chat.noExistingTopics")}
              </div>
            ) : (
              threads.map((th) => (
                <SheetRow
                  key={th.id}
                  label={th.subject?.trim() || t("common.noSubject")}
                  sub={th.snippet ?? undefined}
                  onClick={() => stageForward(th.id, picked.id)}
                />
              ))
            )}
          </div>
        ) : (
          // Step 1 — pick a contact (→ its topics) or type a brand-new address.
          <>
            <div className="px-4 pb-2">
              {/* No autoFocus: on mobile the on-screen keyboard popping open the instant
                  the sheet appears covered the recipient list and shoved the panel up.
                  The user taps the field when they actually want to search. */}
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("chat.searchContactOrAddress")}
                className="h-9 w-full rounded-lg px-3 text-sm outline-none"
                style={{ background: "var(--chat-header)", border: "1px solid var(--border)" }}
              />
            </div>
            <div className="pb-2">
              {emailGuesses
                .filter((e) => !filtered.some((c) => c.email.toLowerCase() === e))
                .map((e) => (
                  <SheetRow
                    key={e}
                    icon={<Send className="h-5 w-5" />}
                    label={t("chat.sendToAddress", { email: e })}
                    onClick={() => stageDraft([{ address: e, name: null }], e, "new")}
                  />
                ))}
              {filtered.length > 0 && filteredGroups.length > 0 && (
                <div className="px-4 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("chats.tab.person")}
                </div>
              )}
              {filtered.slice(0, 40).map((c) => (
                <SheetRow
                  key={c.id}
                  icon={<Avatar name={c.name} color={c.avatarColor} email={c.email} size={32} />}
                  label={c.name}
                  sub={c.email}
                  onClick={() => setPicked(c)}
                />
              ))}
              {filteredGroups.length > 0 && (
                <div className="px-4 pb-1 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("chats.section.groups")}
                </div>
              )}
              {filteredGroups.slice(0, 40).map((g) => (
                <SheetRow
                  key={g.threadId}
                  icon={<Users className="h-5 w-5" />}
                  label={g.customName?.trim() || g.subject?.trim() || t("common.noSubject")}
                  sub={g.participants
                    .map((p) => displayNameFor(p.name, p.address ?? ""))
                    .filter(Boolean)
                    .join(", ")}
                  onClick={() => stageForward(g.threadId, g.contactId)}
                />
              ))}
              {filtered.length === 0 && filteredGroups.length === 0 && emailGuesses.length === 0 && (
                <div className="px-4 py-6 text-center text-sm" style={{ color: "var(--muted)" }}>
                  {t("chat.noContactsFound")}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}


// "Add someone to this conversation" — the app-native picker that replaces the
// old window.prompt: search your address book or type any address, tap to add.
// Whoever you pick is folded into the cast for the next send; replies quote the
// parent by default, so a looped-in person gets the context (see includeHistory).
// Review / manage a conversation's silent members — people auto-Bcc'd on every
// message you send here. Honest framing: they receive only your messages (which may
// quote others' replies), and a reply of theirs would expose them.
function SilentMembersSheet({
  members,
  onAdd,
  onRemove,
  onClose,
}: {
  members: AddressDTO[];
  onAdd: () => void;
  onRemove: (address: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const dir = useLocale() === "he" ? "rtl" : "ltr";
  return (
    <BottomSheet onClose={onClose} title={t("chat.silent.manageTitle")}>
      <div dir={dir}>
        <p className="px-4 pb-3 text-[0.75rem]" style={{ color: "var(--muted)" }}>
          {t("chat.silent.manageHint")}
        </p>
        <ul className="px-2">
          {members.map((m, i) => (
            <li
              key={m.address ?? i}
              className="flex items-center gap-3 px-2 py-2"
              style={{ borderBottom: "1px solid var(--border)" }}
            >
              <Avatar
                name={displayNameFor(m.name, m.address ?? "")}
                color={avatarColor(m.address ?? "")}
                email={m.address ?? ""}
                size={36}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" dir="auto">
                  {displayNameFor(m.name, m.address ?? "")}
                </div>
                <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="ltr">
                  {m.address}
                </div>
              </div>
              <button
                onClick={() => onRemove(m.address ?? "")}
                aria-label={t("chat.silent.remove")}
                className="rounded-full p-1.5 active:scale-95"
                style={{ color: "var(--muted)" }}
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
        <SheetRow
          icon={<UserPlus className="h-5 w-5" style={{ color: "var(--accent)" }} />}
          label={t("chat.silent.add")}
          onClick={onAdd}
        />
      </div>
    </BottomSheet>
  );
}

function AddRecipientSheet({
  accountEmail,
  existing,
  onClose,
  onPick,
  onPickSilent,
  title,
  hint,
  note,
}: {
  accountEmail: string;
  existing: AddressDTO[];
  onClose: () => void;
  onPick: (address: string, name: string | null) => void;
  // When provided, the picker offers a visible/silent toggle at the top, so you
  // choose — at the moment of adding someone — whether they join the conversation
  // visibly (To) or as a hidden Bcc member. Without it, the picker adds visibly.
  onPickSilent?: (address: string, name: string | null) => void;
  // Optional copy overrides so the same picker can serve "loop someone in" and
  // "add a silent member"; `note` renders a highlighted caveat (e.g. exposure).
  title?: string;
  hint?: string;
  note?: string;
}) {
  const t = useT();
  const dir = useLocale() === "he" ? "rtl" : "ltr";
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [q, setQ] = useState("");
  // Visible (To) vs silent (hidden Bcc). Only meaningful when onPickSilent is set.
  const [silent, setSilent] = useState(false);
  // Route a pick to the chosen lane. When the silent lane is active but no
  // handler was given, fall back to the visible one (never drop the pick).
  const pick = (address: string, name: string | null) =>
    silent && onPickSilent ? onPickSilent(address, name) : onPick(address, name);

  useEffect(() => {
    let alive = true;
    api
      .contacts()
      .then((r) => alive && setContacts(r.contacts))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Hide everyone already on the next send (and yourself) — the picker only
  // offers people you can actually add.
  const taken = useMemo(() => {
    const s = new Set<string>([accountEmail.toLowerCase()]);
    for (const r of existing) s.add((r.address ?? "").toLowerCase());
    return s;
  }, [existing, accountEmail]);

  const ql = q.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      contacts.filter(
        (c) => !taken.has(c.email.toLowerCase()) && contactMatchesQuery(c, ql),
      ),
    [contacts, ql, taken],
  );
  const typed = q.trim().toLowerCase();
  const isEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(typed);
  const manualEmail = isEmail && !taken.has(typed) ? typed : null;
  const selfTyped = isEmail && typed === accountEmail.toLowerCase();
  const emailGuesses = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (e: string) => {
      const l = e.toLowerCase();
      if (!seen.has(l) && !taken.has(l)) {
        seen.add(l);
        out.push(l);
      }
    };
    if (manualEmail) add(manualEmail);
    for (const g of emailDomainSuggestions(q)) add(g);
    return out;
  }, [q, manualEmail, taken]);

  // Enter commits a valid typed address, else the top matching contact — so
  // typing a name and hitting Enter picks that person.
  function commitTyped() {
    if (manualEmail) pick(manualEmail, null);
    else if (filtered.length) pick(filtered[0].email, filtered[0].name);
    else if (emailGuesses.length) pick(emailGuesses[0], null);
  }

  return (
    <BottomSheet onClose={onClose} title={title ?? t("chat.addRecipientTitle")}>
      <div dir={dir}>
        <p className="px-4 pb-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
          {silent ? t("chat.silent.addHint") : hint ?? t("chat.addRecipientHint")}
        </p>
        {/* Visible vs silent (hidden Bcc) — the choice made right when you add
            someone to the conversation. */}
        {onPickSilent && (
          <div className="px-4 pb-2">
            <div
              className="flex rounded-lg p-0.5 text-xs font-medium"
              style={{ background: "var(--chat-header)", border: "1px solid var(--border)" }}
            >
              <button
                onClick={() => setSilent(false)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5"
                style={{
                  background: silent ? "transparent" : "var(--accent)",
                  color: silent ? "var(--muted)" : "#fff",
                }}
              >
                <Eye className="h-3.5 w-3.5" />
                {t("chat.silent.modeVisible")}
              </button>
              <button
                onClick={() => setSilent(true)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5"
                style={{
                  background: silent ? "var(--accent)" : "transparent",
                  color: silent ? "#fff" : "var(--muted)",
                }}
              >
                <EyeOff className="h-3.5 w-3.5" />
                {t("chat.silent.modeSilent")}
              </button>
            </div>
          </div>
        )}
        {(silent ? t("chat.silent.warning") : note) && (
          <div
            className="mx-4 mb-2 rounded-lg px-3 py-2 text-[0.75rem]"
            style={{
              background: "var(--chat-header)",
              border: "1px solid var(--border)",
              color: "var(--muted)",
            }}
            dir="auto"
          >
            {silent ? t("chat.silent.warning") : note}
          </div>
        )}
        <div className="px-4 pb-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              // Skip while an IME is composing — Enter there confirms the
              // candidate text, it must not pick a recipient off a half-typed
              // query (a wrong pick here addresses a real outgoing email).
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitTyped();
              }
            }}
            placeholder={t("chat.searchContactOrAddress")}
            dir="auto"
            className="h-9 w-full rounded-lg px-3 text-sm outline-none"
            style={{ background: "var(--chat-header)", border: "1px solid var(--border)" }}
          />
        </div>
        {selfTyped && (
          <div className="px-4 pb-2 text-[0.75rem]" style={{ color: "#dc2626" }} dir="auto">
            {t("chat.yourOwnAddress")}
          </div>
        )}
        <div className="pb-2">
          {emailGuesses
            .filter((e) => !filtered.some((c) => c.email.toLowerCase() === e))
            .map((e) => (
              <SheetRow
                key={e}
                icon={<UserPlus className="h-5 w-5" style={{ color: "var(--accent)" }} />}
                label={t("chat.addEmail", { email: e })}
                onClick={() => pick(e, null)}
              />
            ))}
          {filtered.slice(0, 40).map((c) => (
            <SheetRow
              key={c.id}
              icon={<Avatar name={c.name} color={c.avatarColor} email={c.email} size={32} />}
              label={c.name}
              sub={c.email}
              onClick={() => pick(c.email, c.name)}
            />
          ))}
          {filtered.length === 0 && emailGuesses.length === 0 && (
            <div className="px-4 py-6 text-center text-sm" style={{ color: "var(--muted)" }}>
              {q.trim() ? t("chat.noContactsFound") : t("chat.noMoreContacts")}
            </div>
          )}
        </div>
      </div>
    </BottomSheet>
  );
}
