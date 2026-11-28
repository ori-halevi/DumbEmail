"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Eye,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Palette,
  Paperclip,
  Pencil,
  PenLine,
  RemoveFormatting,
  Send,
  Strikethrough,
  TextQuote,
  Underline,
  X,
} from "lucide-react";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import { SelectionFormatBar } from "@/components/ui/SelectionFormatBar";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useBackClose } from "@/components/util/useBackClose";
import { useOnEscape } from "@/components/util/useOnEscape";
import { HtmlBody } from "@/components/email/HtmlBody";
import { sanitizeEmailHtml } from "@/lib/mail/html";
import {
  activeSignatureBody,
  activeSignatureHtml,
  fontFamilyFor,
  type ComposeFont,
} from "@/lib/prefs/prefs";

// Expanded editing: the composer, become a page.
//
// WHY IT IS NOT CALLED A LETTER, although that is how it was designed and how
// it still reads in these comments. "A letter" tells the person that what
// they send from here ARRIVES as something else — a different kind of object
// at the other end — and nothing of the sort happens: it is the same email,
// with the same headers, in the same conversation, written with more tools.
// A name that promises a difference the recipient will never see is the same
// lie as a feature email cannot carry, only quieter. So to the person this is
// the composer, expanded.
//
// WHY IT EXISTS AT ALL. The chat composer's formatting stops where Telegram's
// does — bold, italic, underline, strikethrough, mono, link, back-to-plain —
// and that ceiling is deliberate (see SelectionFormatBar). But email really
// can carry colour, a highlight, a font, a size, lists and alignment, and
// refusing them would be the opposite failure to inventing a feature:
// pretending the medium is poorer than it is. So they are all here, behind one
// button, on a surface that gives them room. Reaching for them is a decision;
// you cannot make it by accident while chatting.
//
// WHY IT REPLACES THE COMPOSER INSTEAD OF COVERING THE SCREEN. A full-screen
// surface would be a different PLACE, and you would have had to leave the
// conversation to get to it — which would also say "this is another kind of
// message", the very thing the name above refuses to say. This is the same
// place with a bigger desk: the
// composer row — the field, the paperclip, the send button — gives way to the
// page, the chat stays above it, and Back puts the row back. The white page is
// not decoration either: it is what rich mail actually lands on at the other
// end (the paper canvas in HtmlBody), so writing on white is writing on what
// the recipient will be reading.
//
// IT IS A VIEW, NOT A SECOND MESSAGE. The letter edits the SAME text as the
// composer: it opens with the composer's HTML, mirrors every keystroke back
// into it, and sends through the one send path there has always been. That is
// what keeps drafts, recipients, the quote toggle, attachments, the undo
// window and the forward flow working here without a line of their own — and
// it is why closing the letter leaves your words in the composer rather than
// throwing them away.
//
// WHAT COMES OUT IS 1995 HTML, ON PURPOSE. Font and size are applied with
// styleWithCSS OFF, which emits <font face> and <font size="1..7">, because
// that is what every mail client on earth renders and what our own reader maps
// back to pixels (see legacyFontSize in lib/mail/html.ts). Colour and
// highlight need CSS mode — there is no honest legacy tag for a background —
// and the renderer keeps those two properties. A size in CSS keywords
// ("x-large", which is what CSS mode emits) is the one thing that would NOT
// survive the round trip, so it is the one thing not used.

/** The 1..7 scale, labelled by what it actually renders as. */
const SIZES: { value: string; px: number }[] = [
  { value: "2", px: 13 },
  { value: "3", px: 16 },
  { value: "4", px: 18 },
  { value: "5", px: 24 },
  { value: "6", px: 32 },
];

const FONTS: ComposeFont[] = ["sans", "serif", "mono"];

// Text colours, and the lighter set that works as a highlight behind black
// text. Both are the palette the old composer toolbar carried, which is where
// colour belonged all along.
const TEXT_COLORS = ["#dc2626", "#ea580c", "#16a34a", "#2563eb", "#7c3aed", "#0d9488", "#111827"];
const HILITE_COLORS = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa"];

// The page's own colours, deliberately NOT theme variables. This is paper —
// the same white the recipient's client gives rich mail — and a letter written
// on a dark page would be written in colours that stop meaning anything the
// moment it is sent.
const PAPER = "#ffffff";
const PAPER_INK = "#111827";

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
  /** The composer's HTML at the moment the letter opened. */
  initialHtml: string;
  /** Every change, mirrored back into the composer (which saves the draft). */
  onSync: (html: string) => void;
  /** Close and stay in the chat — the words are already in the composer. */
  onClose: () => void;
  /**
   * Hand the send back to the host, which owns it. Optional: a host with its
   * own send button (the new-conversation forms) passes nothing, and no second
   * send appears here — a surface should only offer what the place it is in
   * can actually do.
   */
  onSend?: () => void;
  /**
   * The moment a close STARTS, before the exit animation — not 160ms later,
   * when onClose runs.
   *
   * It exists for the keyboard. Android raises it only for a focus that
   * happens inside a user gesture, and by the time the animation has played
   * the tap is long over: the row came back with no focus and no keyboard,
   * and the person had to tap the field again to carry on typing. The host
   * uses this to put focus back while the gesture is still live.
   */
  onLeaveStart?: () => void;
  /**
   * Open the chat's own attachment picker. A letter with a document attached
   * to it is the most ordinary letter there is, and the paperclip went away
   * with the composer row — so it comes back here, wired to the same picker
   * and the same staged-files strip, which stays visible above the page.
   * Optional, for hosts that cannot attach anything.
   */
  onAttach?: () => void;
  /** The exact HTML this would be SENT as, for the preview. Optional. */
  buildPreview?: (html: string) => string;
  /**
   * The height of the row this is replacing, measured by the host at the
   * moment it opened. The page grows FROM it, so the first frame is the same
   * size and in the same place as the field the person was typing in.
   */
  fromHeight?: number;
  /**
   * The chat's quote toggle, when there is something to quote. A reply
   * carries a quote of the message it answers; the switch for that belongs
   * wherever the message is being written, and the row it used to live in is
   * not on screen here.
   */
  quote?: { on: boolean; onToggle: () => void };
}) {
  const { prefs, t, locale } = usePrefs();
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [empty, setEmpty] = useState(true);
  const [palette, setPalette] = useState<"text" | "hilite" | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const { closing, requestClose: animateClose } = useAnimatedClose(onClose);
  const requestClose = useCallback(() => {
    onLeaveStart?.();
    animateClose();
  }, [onLeaveStart, animateClose]);
  useOnEscape(requestClose);
  // A transient mode of the chat, like multi-select: Back leaves it and puts
  // the composer row back, rather than leaving the conversation.
  useBackClose(requestClose);

  // GROWING, in pixels, because the vocabulary cannot say this one.
  //
  // .m-sheet and .m-expand are canned keyframes: "rise from off-screen",
  // "scale up from a point". Both were tried here and both read as a new
  // panel arriving — and scaling a page of text up from 32% distorts every
  // letter on the way. What actually happens is narrower than either: a box
  // of a known height becomes a box of another known height, in the same
  // place. Only one of those numbers is knowable at runtime, which is why
  // this is measured here instead of written in CSS, and it is the whole
  // reason this component is allowed its own motion (see the note in the
  // Motion section of globals.css).
  //
  // The content fades in over the same interval, so the toolbar does not
  // appear squashed into a row that has not finished opening.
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

  // ...and shrinking back into the row on the way out, within the exit window
  // the close hook allows (EXIT_MS), so the collapse is finished rather than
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

  // Fill the editor once, from the composer. Not a controlled value: React
  // re-rendering a contentEditable from state fights the caret.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.innerHTML = initialHtml;
    setEmpty((ed.innerText ?? "").trim().length === 0);
    ed.focus();
    // Caret at the END of what is already written, which is where a person
    // carrying a half-typed message into the letter expects to carry on.
    const r = document.createRange();
    r.selectNodeContents(ed);
    r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    // initialHtml is a snapshot by design — see "a view, not a second message".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The last selection that was inside the editor.
  //
  // Needed because this toolbar has real form controls in it: a <select> MUST
  // take focus to open, so by the time it reports a choice the selection the
  // choice was about is gone. The buttons prevent focus from moving at all;
  // the selects rely on this.
  const savedRange = useRef<Range | null>(null);
  useEffect(() => {
    const onSel = () => {
      const ed = editorRef.current;
      const sel = window.getSelection();
      if (!ed || !sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      if (ed.contains(r.commonAncestorContainer)) savedRange.current = r.cloneRange();
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const sync = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    setEmpty((ed.innerText ?? "").trim().length === 0);
    onSync(ed.innerHTML);
  }, [onSync]);

  /** Put the caret back where it was, then run a command against it. */
  const run = useCallback(
    (command: string, value?: string, css = false) => {
      const ed = editorRef.current;
      if (!ed) return;
      ed.focus();
      const r = savedRange.current;
      if (r && ed.contains(r.commonAncestorContainer)) {
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
      }
      try {
        document.execCommand("styleWithCSS", false, css ? "true" : "false");
      } catch {
        /* not every engine exposes this */
      }
      document.execCommand(command, false, value);
      sync();
    },
    [sync],
  );

  const addLink = useCallback(() => {
    const url = window.prompt(t("chat.linkPrompt"), "https://");
    if (url && url.trim()) run("createLink", url.trim());
  }, [run, t]);

  // Signing is a thing the person DOES, at the moment they mean it — nothing
  // in the app appends a signature any more. insertHTML, not insertText,
  // because the signature is rich: it is written in this same surface, in
  // Settings, with these same tools.
  const insertSignature = useCallback(() => {
    const sig = activeSignatureHtml(prefs);
    if (!sig) return;
    run("insertHTML", `<br><br>${sig}`);
  }, [prefs, run]);

  // "Start" and "end" rather than left and right: the letter can be in either
  // script, and the person means the side their text begins on. execCommand
  // only knows left and right, so the editor's own direction resolves it.
  const align = useCallback(
    (where: "start" | "center" | "end") => {
      if (where === "center") {
        run("justifyCenter", undefined, true);
        return;
      }
      const ed = editorRef.current;
      const rtl = ed ? getComputedStyle(ed).direction === "rtl" : locale === "he";
      const toRight = where === (rtl ? "start" : "end");
      run(toRight ? "justifyRight" : "justifyLeft", undefined, true);
    },
    [run, locale],
  );

  // The preview is the real thing: the HTML this letter would be SENT as, put
  // through the same sanitizer and the same renderer an incoming mail goes
  // through. Anything else would be our opinion of the letter rather than the
  // letter — and the whole reason to look is to find out what the other side
  // gets, including what our own rules strip on the way.
  const openPreview = useCallback(() => {
    const ed = editorRef.current;
    if (!ed || !buildPreview) return;
    setPalette(null);
    setPreview(sanitizeEmailHtml(buildPreview(ed.innerHTML)));
  }, [buildPreview]);

  const rtlUi = locale === "he";
  const AlignStartIcon = rtlUi ? AlignRight : AlignLeft;
  const AlignEndIcon = rtlUi ? AlignLeft : AlignRight;

  const tool = (
    key: string,
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    active = false,
  ) => (
    <button
      key={key}
      type="button"
      aria-label={label}
      title={label}
      // The selection is the subject of every command here, so a tap must not
      // move focus out of the editor and collapse it.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors active:bg-black/10"
      style={{
        color: active ? "var(--accent)" : "var(--fg)",
        background: active ? "color-mix(in srgb, var(--accent) 14%, transparent)" : undefined,
      }}
    >
      {icon}
    </button>
  );

  const swatch = (color: string, onClick: () => void) => (
    <button
      key={color}
      type="button"
      aria-label={t("chat.swatch", { color })}
      title={color}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="h-7 w-7 shrink-0 rounded-full"
      style={{ background: color, border: "1px solid var(--border)" }}
    />
  );

  const divider = (key: string) => (
    <span
      key={key}
      aria-hidden
      className="mx-1 h-5 w-px shrink-0"
      style={{ background: "var(--border)" }}
    />
  );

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
        {/* The way out at the START, the actions at the END — the app's own bar
            order, so a person knows where to reach before they look. */}
        <div className="flex items-center gap-1 px-1.5 py-1.5">
          <button
            type="button"
            onClick={requestClose}
            aria-label={t("common.close")}
            className="flex h-9 w-9 items-center justify-center rounded-full"
            style={{ color: "var(--fg)" }}
          >
            <X className="h-5 w-5" />
          </button>
          <div
            className="min-w-0 flex-1 truncate text-sm font-semibold"
            style={{ color: "var(--fg)" }}
          >
            {preview !== null ? t("chat.expanded.previewTitle") : t("chat.expanded.title")}
          </div>
          {onAttach
            ? tool("attach", t("chat.attachFile"), onAttach, <Paperclip className="h-5 w-5" />)
            : null}
          {quote
            ? tool(
                "quote",
                quote.on ? t("chat.quoteOn") : t("chat.quoteOff"),
                quote.onToggle,
                quote.on ? (
                  <TextQuote className="h-5 w-5" />
                ) : (
                  <span className="flex items-center gap-0.5 text-[0.625rem] font-medium">
                    <TextQuote className="h-4 w-4" />
                  </span>
                ),
                // Lit when the quote is OFF, which is the state worth noticing:
                // on is the default and the quiet one, exactly as in the row.
                !quote.on,
              )
            : null}
          {buildPreview
            ? tool(
                "preview",
                preview !== null ? t("chat.expanded.backToEdit") : t("chat.expanded.preview"),
                () => (preview !== null ? setPreview(null) : openPreview()),
                preview !== null ? <Pencil className="h-5 w-5" /> : <Eye className="h-5 w-5" />,
                preview !== null,
              )
            : null}
          {onSend ? (
            <button
              type="button"
              onClick={onSend}
              disabled={empty}
              aria-label={t("common.send")}
              className="flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40"
              style={{ background: "var(--accent)", color: "#fff" }}
            >
              <Send className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        {/* The toolbar. One scrolling row rather than a wrapping block: it keeps
            the page's height steady while writing, and a phone at a large
            system font scale cannot fit this many controls across. Gone in
            preview, where there is nothing to format. */}
        {preview === null && (
          <div style={{ borderTop: "1px solid var(--border)" }}>
            <div className="scroll-row flex items-center gap-0.5 overflow-x-auto px-1.5 py-1">
              {tool("b", t("chat.fmt.bold"), () => run("bold"), <Bold className="h-4 w-4" />)}
              {tool("i", t("chat.fmt.italic"), () => run("italic"), <Italic className="h-4 w-4" />)}
              {tool(
                "u",
                t("chat.fmt.underline"),
                () => run("underline"),
                <Underline className="h-4 w-4" />,
              )}
              {tool(
                "s",
                t("chat.fmt.strike"),
                () => run("strikeThrough"),
                <Strikethrough className="h-4 w-4" />,
              )}
              {divider("d1")}
              {tool(
                "color",
                t("chat.fmt.color"),
                () => setPalette((p) => (p === "text" ? null : "text")),
                <Palette className="h-4 w-4" />,
                palette === "text",
              )}
              {tool(
                "hilite",
                t("chat.palette.hilite"),
                () => setPalette((p) => (p === "hilite" ? null : "hilite")),
                <Highlighter className="h-4 w-4" />,
                palette === "hilite",
              )}
              {divider("d2")}
              <select
                aria-label={t("chat.fmt.font")}
                title={t("chat.fmt.font")}
                defaultValue=""
                onChange={(e) => {
                  const f = e.target.value as ComposeFont;
                  if (f) run("fontName", fontFamilyFor(f));
                  e.target.value = "";
                }}
                className="h-9 shrink-0 rounded-lg px-2 text-xs"
                style={{
                  background: "transparent",
                  border: "1px solid var(--border)",
                  color: "var(--fg)",
                }}
              >
                <option value="">{t("chat.fmt.font")}</option>
                {FONTS.map((f) => (
                  <option key={f} value={f}>
                    {t(`settings.compose.font.${f}`)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("chat.fmt.size")}
                title={t("chat.fmt.size")}
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) run("fontSize", e.target.value);
                  e.target.value = "";
                }}
                className="h-9 shrink-0 rounded-lg px-2 text-xs"
                style={{
                  background: "transparent",
                  border: "1px solid var(--border)",
                  color: "var(--fg)",
                }}
              >
                <option value="">{t("chat.fmt.size")}</option>
                {SIZES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.px}
                  </option>
                ))}
              </select>
              {divider("d3")}
              {tool(
                "ul",
                t("chat.fmt.list"),
                () => run("insertUnorderedList"),
                <List className="h-4 w-4" />,
              )}
              {tool(
                "ol",
                t("chat.fmt.ordered"),
                () => run("insertOrderedList"),
                <ListOrdered className="h-4 w-4" />,
              )}
              {divider("d4")}
              {tool(
                "as",
                t("chat.fmt.alignStart"),
                () => align("start"),
                <AlignStartIcon className="h-4 w-4" />,
              )}
              {tool(
                "ac",
                t("chat.fmt.alignCenter"),
                () => align("center"),
                <AlignCenter className="h-4 w-4" />,
              )}
              {tool(
                "ae",
                t("chat.fmt.alignEnd"),
                () => align("end"),
                <AlignEndIcon className="h-4 w-4" />,
              )}
              {divider("d5")}
              {tool("a", t("chat.fmt.link"), addLink, <Link2 className="h-4 w-4" />)}
              {tool(
                "x",
                t("chat.fmt.clear"),
                () => run("removeFormat"),
                <RemoveFormatting className="h-4 w-4" />,
              )}
              {activeSignatureBody(prefs)
                ? tool(
                    "sig",
                    t("chat.fmt.signature"),
                    insertSignature,
                    <PenLine className="h-4 w-4" />,
                  )
                : null}
            </div>
            {/* The palette opens as a row of its own, under the button that
                asked for it: a popover would cover the words the colour is
                for. */}
            {palette && (
              <div className="m-fade flex items-center gap-1.5 overflow-x-auto px-2 pb-2">
                {/* The way back. A highlight is the one mark here with no
                    "off" of its own — every swatch replaces the colour with
                    another colour, and `removeFormat` would take the bold and
                    the size with it. `transparent` is a real CSS colour and
                    survives the sanitizer, so this says exactly what it means:
                    no highlight, nothing else touched. */}
                {palette === "hilite" && (
                  <button
                    type="button"
                    aria-label={t("chat.palette.none")}
                    title={t("chat.palette.none")}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      run("hiliteColor", "transparent", true);
                      setPalette(null);
                    }}
                    className="h-7 w-7 shrink-0 rounded-full"
                    style={{
                      background:
                        "linear-gradient(to bottom right, transparent 44%, #dc2626 44%, #dc2626 56%, transparent 56%)",
                      border: "1px solid var(--border)",
                    }}
                  />
                )}
                {(palette === "text" ? TEXT_COLORS : HILITE_COLORS).map((c) =>
                  swatch(c, () => {
                    // CSS mode, which is the only way a highlight can be
                    // expressed at all, and what the renderer keeps for both
                    // properties.
                    run(palette === "text" ? "foreColor" : "hiliteColor", c, true);
                    setPalette(null);
                  }),
                )}
              </div>
            )}
          </div>
        )}

        {/* The page itself. Capped at 42vh so the conversation above it is
            still there to refer to — including with the keyboard up, which is
            when the room is tightest. */}
        <div
          className="letter-page max-h-[42vh] min-h-[9rem] overflow-y-auto px-3 py-3"
          style={{ background: PAPER, color: PAPER_INK }}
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
              the letter — its text, its caret, its undo history — and taking it
              out of the tree to show a preview would mean rebuilding all three
              from a snapshot on the way back. It emptied the letter the first
              time it was tried. */}
          <div className={preview !== null ? "hidden" : undefined}>
            <>
              {/* The chat-grade marks, pointed at THIS editor. The letter's own
                  toolbar covers them and more, but in the APK those seven are
                  items in Android's selection menu, which comes up over the
                  letter too — so without this, reaching for bold the way the
                  rest of the app teaches you would do nothing here. Draws
                  nothing. */}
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
                // preference says: a letter has paragraphs, and the way out is
                // the button in the bar above.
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
            </>
          </div>
        </div>
      </div>
    </div>
  );
}
