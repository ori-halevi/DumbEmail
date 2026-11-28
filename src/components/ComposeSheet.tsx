"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Paperclip, Pencil, Plus, Type, X } from "lucide-react";
import { api } from "@/lib/client/api";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { useKeyboardViewport } from "@/components/util/useKeyboardViewport";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { fontFamilyFor } from "@/lib/prefs/prefs";
import { composedBodyHtml, htmlToText, textToHtml } from "@/lib/mail/outgoing";
import { ExpandedComposer } from "@/components/screens/ExpandedComposer";
import { AttachInput, AttachStrip, useAttachments } from "@/components/ui/AttachFiles";

// A pragmatic email shape check — good enough to stop an obviously-broken
// address ("", "bob", "bob@") from being sent and failing opaquely at SMTP.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Editing a draft that is already in the mailbox.
//
// Starting a conversation does not come through here any more: picking who it
// is with takes the person straight into the empty chat, with the composer
// every other message is written in (see pending-new). What is left is the
// one case that is genuinely about a saved object — a draft in the Drafts
// space, opened to be changed and either sent or left again.
//
// It keeps itself. Leaving with text in it REPLACES the draft it came from
// rather than asking whether to throw the edit away: a draft is already a
// thing that exists, and the only honest answer to "discard?" when nothing
// has been lost is not to ask.
export function ComposeSheet({
  to,
  alsoTo,
  onClose,
  initialSubject,
  initialBody,
  draftToDelete,
  onSaved,
  recipientEditable = false,
}: {
  to: { address: string; name: string | null };
  /**
   * The rest of the draft's recipients, kept whole.
   *
   * A draft is opened here to be finished, and it carries whoever it was
   * written for. Passing only the first address — which this screen used to
   * do — sent a group's half-written message to one person and deleted the
   * draft that recorded the other two, with nothing on screen to say so.
   */
  alsoTo?: { address: string; name: string | null }[];
  onClose: () => void;
  // Prefill — used when this composer is opened to edit an existing NEW-conversation
  // draft (from the Drafts space), so the saved subject/body come back for editing.
  initialSubject?: string;
  initialBody?: string;
  // Coordinates of the IMAP draft this compose came FROM: on SEND it's removed (the
  // conversation now exists); on SAVE it's the `prev` we replace (one copy, no dupes).
  draftToDelete?: { mailbox: string; uid: number } | null;
  // Fired after "save as draft" succeeds, so a caller (the Drafts space) can refresh.
  onSaved?: () => void;
  // Show an editable "To" field. Set when composing from a draft — a draft may carry
  // no (or a wrong) recipient, and a fixed prop would leave it unsendable/unsavable.
  recipientEditable?: boolean;
}) {
  const t = useT();
  const { prefs } = usePrefs();
  const router = useRouter();
  const [toAddr, setToAddr] = useState(to.address ?? "");
  const [subject, setSubject] = useState(initialSubject ?? "");
  const [body, setBody] = useState(initialBody ?? "");
  // The same message, formatted. Null until the expanded composer has been
  // used: a plain first line stays a plain-text mail, and only what the person
  // actually styled brings an HTML part with it.
  const [bodyHtml, setBodyHtml] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const attach = useAttachments();
  const composedStyle = {
    fontFamily: fontFamilyFor(prefs.composeFont),
    fontSizePx: prefs.composeSize,
    color: prefs.composeColor,
  };
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  // The recipient actually used: the editable field when shown, else the fixed
  // prop. The name goes with the ADDRESS — keeping the original name against a
  // typed-over address produced mail headed "Alice <bob@…>".
  const recipient = (): { address: string; name: string | null } =>
    recipientEditable
      ? { address: toAddr.trim(), name: toAddr.trim() === to.address ? to.name : null }
      : to;
  /** Everyone this goes to: the one in the field, plus the draft's others. */
  const allRecipients = (): { address: string; name: string | null }[] => {
    const first = recipient();
    const rest = (alsoTo ?? []).filter(
      (r) => r.address && r.address.toLowerCase() !== first.address.toLowerCase(),
    );
    return [first, ...rest];
  };
  // Synchronous guard against a double-tap/double-Enter opening two conversations
  // (the `sending` state updates async, so it can be passed twice before re-render).
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const name = to.name?.trim() || to.address;
  // Keep the sheet (and its inputs) above the on-screen keyboard.
  const containerRef = useRef<HTMLDivElement>(null);
  useKeyboardViewport(containerRef);

  // A single guarded close used by every dismissal path (X, Cancel, backdrop,
  // Esc, hardware Back). Closing mid-send is blocked; closing with text keeps
  // it — the save replaces the draft this was opened from, so leaving is never
  // a decision about losing work.
  function attemptClose() {
    if (sendingRef.current) return "keep"; // mid-send: ignore Back, stay open
    if (savingDraft) return "keep";
    // Text is kept; files are not, because the draft route cannot carry them
    // (the sheet says so while they are staged). Attachments alone are
    // therefore not a reason to hold the sheet open.
    if (subject.trim() || body.trim()) {
      // If the save cannot happen — no valid recipient on a draft that never
      // had one, or no network — the sheet still CLOSES. A ✕ that does
      // nothing, with no way to find out why, is worse than losing an edit to
      // a draft that is still sitting in the mailbox as it was.
      void saveAsDraft().catch(() => onClose());
      return "keep";
    }
    onClose();
  }
  useOnEscape(attemptClose);
  useBackClose(attemptClose);

  async function start() {
    if ((!body.trim() && !attach.files.length) || sendingRef.current) return;
    const rcpt = recipient();
    if (!EMAIL_RE.test(rcpt.address)) {
      setError(t("chats.errInvalidEmail"));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(null);
    // No signature is appended here any more: it is added by hand, from the
    // expanded composer's own button, and only where the person asked for it.
    const finalBody = body.trim();
    try {
      const res = await api.compose({
        to: allRecipients(),
        subject: subject.trim(),
        body: finalBody,
        bodyHtml: bodyHtml
          ? composedBodyHtml(bodyHtml, composedStyle)
          : composedBodyHtml(textToHtml(finalBody), composedStyle),
        files: attach.files.length ? attach.files : undefined,
      });
      // If this compose was editing a saved new-conversation draft, the message is
      // now sent — remove that IMAP draft so it doesn't linger as an unsent copy.
      if (draftToDelete) {
        await api.discardShelfDraft(draftToDelete.mailbox, draftToDelete.uid).catch(() => {});
      }
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.loadFailed"));
      setSending(false);
      sendingRef.current = false; // allow a retry after a failure
    }
  }

  // Park the compose as a draft in the real mailbox WITHOUT sending — email keeps
  // unsent drafts, and this is how you create a new-conversation one. Replaces the
  // draft we're editing (draftToDelete → prev) so re-saving doesn't spawn duplicates.
  async function saveAsDraft() {
    if (sendingRef.current || savingDraft) return;
    if (!subject.trim() && !body.trim()) {
      onClose();
      return;
    }
    const rcpt = recipient();
    if (!EMAIL_RE.test(rcpt.address)) {
      setError(t("chats.errInvalidEmail"));
      return;
    }
    setSavingDraft(true);
    setError(null);
    try {
      await api.saveNewDraft({
        to: allRecipients(),
        subject: subject.trim(),
        body: body.trim(),
        // The draft keeps the formatting too — a draft that came back plain
        // would quietly undo the work on the way to the mailbox.
        bodyHtml: bodyHtml
          ? composedBodyHtml(bodyHtml, composedStyle)
          : composedBodyHtml(textToHtml(body.trim()), composedStyle),
        prev: draftToDelete ?? null,
      });
      onSaved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.loadFailed"));
      setSavingDraft(false);
    }
  }

  return (
    <>
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
      onClick={attemptClose}
    >
      <div className="m-backdrop absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
      <div
        className="m-sheet relative z-10 w-full max-w-md rounded-t-2xl p-4 sm:rounded-2xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-semibold" dir="auto">
            {recipientEditable
              ? t("threads.newMessageTitle")
              : t("threads.newTopicTitle", { name })}
          </span>
          <button onClick={attemptClose} aria-label={t("common.close")}>
            <X className="h-5 w-5" style={{ color: "var(--muted)" }} />
          </button>
        </div>

        {recipientEditable && (
          <input
            value={toAddr}
            onChange={(e) => setToAddr(e.target.value)}
            placeholder={t("threads.toPlaceholder")}
            type="email"
            dir="ltr"
            className="mb-2 w-full rounded-lg px-3 py-2 text-sm outline-none"
            style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
          />
        )}

        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t("threads.subject")}
          dir="auto"
          className="mb-2 w-full rounded-lg px-3 py-2 text-sm outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />
        {/* The same two ways to write as in a conversation: the plain field,
            and the expanded surface behind the letterform — a first message is
            as likely to want formatting as any other, and a form that only
            offered plain text was the reason the two composers drifted. */}
        {expanded ? (
          <ExpandedComposer
            initialHtml={bodyHtml ?? textToHtml(body)}
            onSync={(html) => {
              setBodyHtml(html);
              // The plain field stays the source of truth for "is there
              // anything to send" and for the draft, so it follows along.
              setBody(htmlToText(html));
            }}
            buildPreview={(html) => composedBodyHtml(html, composedStyle)}
            onClose={() => setExpanded(false)}
            onAttach={attach.open}
          />
        ) : (
          <div className="relative">
            <textarea
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                // Typed plain text replaces whatever was styled before: the
                // field the person is looking at is the message.
                setBodyHtml(null);
              }}
              placeholder={t("threads.firstMessage")}
              dir="auto"
              rows={4}
              autoFocus
              className="w-full resize-none rounded-lg px-3 py-2 pb-9 text-sm outline-none"
              style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
            />
            <button
              type="button"
              onClick={attach.open}
              aria-label={t("chat.attachFile")}
              title={t("chat.attachFile")}
              className="absolute bottom-1.5 end-9 flex h-7 w-7 items-center justify-center rounded-lg"
              style={{ color: "var(--muted)" }}
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label={t("chat.expanded.open")}
              title={t("chat.expanded.open")}
              className="absolute bottom-1.5 end-2 flex h-7 w-7 items-center justify-center rounded-lg"
              style={{ color: "var(--muted)" }}
            >
              <Type className="h-4 w-4" />
            </button>
          </div>
        )}

        <AttachInput inputRef={attach.inputRef} onPick={attach.pick} />
        <AttachStrip files={attach.files} onRemove={attach.remove} />

        {(error || attach.error) && (
          <p className="mt-2 text-[0.75rem]" style={{ color: "#ef4444" }}>
            {error ?? attach.error}
          </p>
        )}
        {/* Said out loud rather than discovered later: a draft is a message in
            the mailbox, and the draft route carries text only. Dropping the
            files silently is the kind of quiet lie this app does not tell. */}
        {attach.files.length > 0 && (
          <p className="mt-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {t("chat.draftNoFiles")}
          </p>
        )}

        <div className="mt-3 flex items-center justify-end gap-2">
          <button
            onClick={attemptClose}
            className="rounded-lg px-4 py-2 text-sm font-medium"
            style={{ border: "1px solid var(--border)" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={start}
            disabled={(!body.trim() && !attach.files.length) || sending || savingDraft}
            className="flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t("threads.startTopic")}
          </button>
        </div>
      </div>
    </div>
    </>
  );
}
