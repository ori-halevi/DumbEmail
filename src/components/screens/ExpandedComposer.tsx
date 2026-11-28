"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { SelectionFormatBar } from "@/components/ui/SelectionFormatBar";
import { ComposerTools, PAPER, PAPER_INK } from "@/components/ui/ComposerTools";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useBackClose } from "@/components/util/useBackClose";
import { useOnEscape } from "@/components/util/useOnEscape";
import { HtmlBody } from "@/components/email/HtmlBody";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import { fontFamilyFor } from "@/lib/prefs/prefs";

// Expanded editing for a host that has no editor of its own.
//
// The chat does not use this: there, the composer itself becomes the page
// (see ChatScreen), because its contentEditable owns the draft, the reply
// target and the send, and must not be rebuilt just because somebody asked
// for more tools. The new-conversation forms are the other case — their body
// is a plain <textarea>, so there is nothing to grow, and this supplies both
// the editor and the page around it.
//
// WHY IT IS NOT CALLED A LETTER, although that is how it was designed.
// "A letter" tells the person that what they send from here ARRIVES as
// something else — a different kind of object at the other end — and nothing
// of the sort happens: the same email, the same headers, the same
// conversation, written with more tools. A name that promises a difference
// the recipient will never see is the same lie as a feature email cannot
// carry, only quieter.
//
// IT IS A VIEW, NOT A SECOND MESSAGE. It opens with the host's text, mirrors
// every change straight back, and sends through the host's own send. That is
// what keeps drafts, recipients and attachments working here without a line
// of their own, and why closing it leaves the words where they were.

export function ExpandedComposer({
  initialHtml,
  onSync,
  onClose,
  onSend,
  onAttach,
  onLeaveStart,
  buildPreview,
  fromHeight,
  quote,
}: {
  /** The host's text, as HTML, at the moment this opened. */
  initialHtml: string;
  /** Every change, mirrored back (the host saves the draft). */
  onSync: (html: string) => void;
  /** Close and hand the words back. */
  onClose: () => void;
  /**
   * Send, for a host whose own send button is off screen while this is up.
   * Optional: the forms keep their buttons, and a surface should only offer
   * what the place it is in can actually do.
   */
  onSend?: () => void;
  /** Open the host's attachment picker. Optional. */
  onAttach?: () => void;
  /**
   * The moment a close STARTS, before the exit animation — not 160ms later,
   * when onClose runs. It exists for the keyboard: Android raises it only for
   * a focus that happens inside a user gesture, and by the time the animation
   * has played the tap is long over.
   */
  onLeaveStart?: () => void;
  /** The exact HTML this would be SENT as, for the preview. Optional. */
  buildPreview?: (html: string) => string;
  /** The height of the field this replaced, so the page grows out of it. */
  fromHeight?: number;
  /** The chat's quote toggle, where there is something to quote. */
  quote?: { on: boolean; onToggle: () => void };
}) {
  const { prefs, t } = usePrefs();
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [empty, setEmpty] = useState(true);
  const [preview, setPreview] = useState<string | null>(null);
  const { closing, requestClose: animateClose } = useAnimatedClose(onClose);
  const requestClose = useCallback(() => {
    onLeaveStart?.();
    animateClose();
  }, [onLeaveStart, animateClose]);
  useOnEscape(requestClose);
  // A transient mode, like multi-select: Back leaves it and puts the plain
  // field back, rather than leaving the screen.
  useBackClose(requestClose);

  // GROWING, in pixels, because the vocabulary cannot say this one: a box of a
  // known height becomes a box of another known height, in the same place, and
  // only one of those numbers can be written in CSS. See the note in the
  // Motion section of globals.css.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [grown, setGrown] = useState(false);
  const GROW_MS = 320;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !fromHeight) {
      setGrown(true);
      return;
    }
    const target = root.scrollHeight;
    root.style.overflow = "hidden";
    root.style.height = `${fromHeight}px`;
    const frame = requestAnimationFrame(() => {
      root.style.transition = `height ${GROW_MS}ms var(--ease-out)`;
      root.style.height = `${target}px`;
      setGrown(true);
    });
    // Let go of the fixed height once it is open: the page's own height
    // changes afterwards (the palette row, a preview), and a pinned height
    // would clip whatever came next.
    const done = window.setTimeout(() => {
      root.style.height = "";
      root.style.overflow = "";
      root.style.transition = "";
    }, GROW_MS + 30);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(done);
    };
  }, [fromHeight]);

  // ...and shrinking back into the field on the way out, within the exit
  // window the close hook allows, so the collapse finishes rather than being
  // cut off mid-way.
  useEffect(() => {
    const root = rootRef.current;
    if (!closing || !root || !fromHeight) return;
    root.style.overflow = "hidden";
    root.style.height = `${root.offsetHeight}px`;
    const frame = requestAnimationFrame(() => {
      root.style.transition = "height 150ms var(--ease-in)";
      root.style.height = `${fromHeight}px`;
    });
    return () => cancelAnimationFrame(frame);
  }, [closing, fromHeight]);

  // Fill the editor once. Not a controlled value: React re-rendering a
  // contentEditable from state fights the caret.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.innerHTML = initialHtml;
    setEmpty((ed.innerText ?? "").trim().length === 0);
    ed.focus();
    // Caret at the END of what is already written, which is where a person
    // carrying a half-typed message in expects to carry on.
    const r = document.createRange();
    r.selectNodeContents(ed);
    r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    // initialHtml is a snapshot by design — see "a view, not a second message".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sync = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    setEmpty((ed.innerText ?? "").trim().length === 0);
    onSync(ed.innerHTML);
  }, [onSync]);

  // The preview is the real thing: the HTML this would be SENT as, put through
  // the same sanitizer and the same renderer an incoming mail goes through.
  // Anything else would be our opinion of the message rather than the message
  // — and the whole reason to look is to find out what the other side gets,
  // including what our own rules strip on the way.
  const togglePreview = useCallback(() => {
    if (preview !== null) {
      setPreview(null);
      return;
    }
    const ed = editorRef.current;
    if (!ed || !buildPreview) return;
    setPreview(sanitizeEmailHtml(buildPreview(ed.innerHTML)));
  }, [preview, buildPreview]);

  return (
    <div ref={rootRef} className="px-2 pb-2 pt-1" data-closing={closing || undefined}>
      <div
        className="flex flex-col overflow-hidden rounded-2xl"
        style={{
          background: "var(--chat-panel)",
          border: "1px solid var(--border)",
          boxShadow: "0 2px 10px rgba(0,0,0,0.18)",
          opacity: grown && !closing ? 1 : 0.25,
          transition: `opacity ${GROW_MS}ms var(--ease-out)`,
        }}
      >
        <ComposerTools
          editorRef={editorRef}
          onChange={sync}
          title={preview !== null ? t("chat.expanded.previewTitle") : t("chat.expanded.title")}
          onClose={requestClose}
          onSend={onSend}
          sendDisabled={empty}
          onAttach={onAttach}
          quote={quote}
          preview={buildPreview ? { open: preview !== null, onToggle: togglePreview } : undefined}
        />

        {/* The page itself. Capped at 42vh so whatever is above it is still
            there to refer to — including with the keyboard up, which is when
            the room is tightest. */}
        <div
          className="letter-page max-h-[42vh] overflow-y-auto px-3 py-3"
          style={{ background: PAPER, color: PAPER_INK, minHeight: "min(9rem, 42vh)" }}
        >
          {preview !== null && (
            <div className="m-fade">
              {/* className on purpose: it switches off HtmlBody's own white
                  canvas (this page already IS the canvas) and, with it, the
                  clean/original toggle — which is the READER's choice about
                  someone else's mail, and has no business in the writer's
                  preview of their own. */}
              <HtmlBody html={preview} className="email-html text-[1rem] leading-relaxed" />
            </div>
          )}
          {/* HIDDEN, never unmounted, while the preview is up: the editor holds
              the message — its text, its caret, its undo history — and taking
              it out of the tree to show a preview would mean rebuilding all
              three from a snapshot on the way back. It emptied the text the
              first time it was tried. */}
          <div className={preview !== null ? "hidden" : undefined}>
            {/* The chat-grade marks, pointed at THIS editor. The toolbar above
                covers them and more, but in the APK those seven are items in
                Android's selection menu, which comes up here too — so without
                this, reaching for bold the way the rest of the app teaches you
                would do nothing. Draws nothing. */}
            <SelectionFormatBar editorRef={editorRef} onChange={sync} commandsOnly />
            <div
              ref={editorRef}
              contentEditable
              role="textbox"
              aria-multiline
              aria-label={t("chat.expanded.title")}
              dir="auto"
              data-placeholder={t("chat.expanded.placeholder")}
              onInput={sync}
              onPaste={() => requestAnimationFrame(sync)}
              // Enter is ALWAYS a newline here, whatever the "Enter sends"
              // preference says: this is a page, and the way out is the bar.
              className="composer-input min-h-[8rem] outline-none"
              style={{
                fontFamily: fontFamilyFor(prefs.composeFont) || undefined,
                fontSize: prefs.composeSize ? `${prefs.composeSize}px` : undefined,
                // The author's own default colour if they set one — never the
                // theme's, which the next command that "preserves" it would
                // write into the mail (see stripThemeColors).
                color: prefs.composeColor || undefined,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
