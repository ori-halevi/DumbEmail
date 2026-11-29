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
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { LinkSheet } from "@/components/ui/LinkSheet";
import { activeSignatureBody, activeSignatureHtml, fontFamilyFor } from "@/lib/prefs/prefs";
import type { ComposeFont } from "@/lib/prefs/prefs";

// The expanded composer's chrome: the bar, the toolbar, the palette, and the
// commands behind them — wrapped around an editor that belongs to SOMEONE
// ELSE.
//
// That is the whole point of it being here rather than inside one screen. The
// chat's composer and the new-conversation forms are different editors with
// different lives: the chat's is a contentEditable that owns the draft, the
// send, the reply target and the attachments, and it must not be unmounted
// and rebuilt just because the person asked for more tools. So the tools
// travel to the editor instead. Give it a ref and a change callback and it
// drives whatever is there.
//
// WHAT IS IN IT, AND WHY NOTHING ELSE. Colour, highlight, font, size, lists,
// alignment, link, back-to-plain, and the signature. Everything email can
// really carry and a chat message should not reach for by accident — the
// chat-grade marks live in the selection itself (see SelectionFormatBar) and
// stop where Telegram's do.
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

/**
 * The page's own colours, deliberately NOT theme variables.
 *
 * This is paper — the same white the recipient's client gives rich mail — and
 * a message written on a dark page would be written in colours that stop
 * meaning anything the moment it is sent. Exported because the editor the
 * tools wrap belongs to the host, and the host paints it.
 */
export const PAPER = "#ffffff";
export const PAPER_INK = "#111827";

export function ComposerTools({
  editorRef,
  onChange,
  title,
  onClose,
  onSend,
  sendDisabled,
  onAttach,
  quote,
  preview,
}: {
  /** The editor these tools act on. It is not ours; we never replace it. */
  editorRef: React.RefObject<HTMLElement | null>;
  /** After any command — the host recomputes "is it empty" and saves a draft. */
  onChange: () => void;
  title: string;
  /** Leave expanded editing. */
  onClose: () => void;
  /** Send, for a host whose send button is not on screen while expanded. */
  onSend?: () => void;
  sendDisabled?: boolean;
  /** Open the host's attachment picker. */
  onAttach?: () => void;
  /** The chat's quote toggle, where there is something to quote. */
  quote?: { on: boolean; onToggle: () => void };
  /** The host renders the preview; this is the switch for it. */
  preview?: { open: boolean; onToggle: () => void; disabled?: boolean };
}) {
  const { prefs, t, locale } = usePrefs();
  const [palette, setPalette] = useState<"text" | "hilite" | null>(null);
  // The row fades in; it has to fade out too, through the same hook every
  // other surface in the app leaves by. Switching between the two palettes is
  // not a close, so it swaps straight over.
  const { closing: paletteClosing, requestClose: closePalette } = useAnimatedClose(() =>
    setPalette(null),
  );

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
      if (ed.contains(r.commonAncestorContainer)) {
        savedRange.current = r.cloneRange();
        setHasSelection(!r.collapsed);
      }
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [editorRef]);

  /** Put the caret back where it was, then run a command against it. */
  const run = useCallback(
    (command: string, value?: string, css = false) => {
      const ed = editorRef.current;
      if (!ed) return;
      ed.focus();
      const r = savedRange.current;
      const sel = window.getSelection();
      if (r && ed.contains(r.commonAncestorContainer)) {
        sel?.removeAllRanges();
        sel?.addRange(r);
      } else if (sel && !ed.contains(sel.focusNode)) {
        // Never touched the field: focus() alone puts the caret at the START
        // of what is there, and insertHTML obeys it — so signing a restored
        // draft put the signature ABOVE the letter. The end is where a person
        // who has not chosen a place means.
        const end = document.createRange();
        end.selectNodeContents(ed);
        end.collapse(false);
        sel.removeAllRanges();
        sel.addRange(end);
      }
      try {
        document.execCommand("styleWithCSS", false, css ? "true" : "false");
      } catch {
        /* not every engine exposes this */
      }
      document.execCommand(command, false, value);
      onChange();
    },
    [editorRef, onChange],
  );

  // A link needs words to attach to: with a collapsed caret
  // `execCommand("createLink")` does nothing at all, so the person was handed
  // a dialog, typed a URL, confirmed — and nothing happened, twice, before
  // they gave up. Microsoft's own test applies: the message would read "select
  // the text you want to link", which is deduced instantly from the field, so
  // the control is disabled instead.
  const [hasSelection, setHasSelection] = useState(false);
  // The sheet's autofocused field takes focus, which collapses the selection —
  // so the range is saved on the way in and put back before the command runs.
  // Same discipline the system prompt needed; the difference is that this time
  // the interruption is ours and happens when we say.
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState("");
  const addLink = useCallback(() => {
    // `savedRange` is already tracking the last selection inside the editor for
    // exactly this reason (the selects steal focus too), and `run` puts it back
    // before every command — so opening a focus-stealing sheet needs no special
    // handling here. Only the words are needed, to show what is being linked.
    setLinkText(savedRange.current?.toString() ?? "");
    setLinkOpen(true);
  }, []);

  // Signing is a thing the person DOES, at the moment they mean it — nothing
  // in the app appends a signature any more. insertHTML, not insertText,
  // because the signature is rich: it is written in this same surface, in
  // Settings, with these same tools.
  const insertSignature = useCallback(() => {
    const sig = activeSignatureHtml(prefs);
    if (!sig) return;
    run("insertHTML", `<br><br>${sig}`);
  }, [prefs, run]);

  // "Start" and "end" rather than left and right: the message can be in either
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
    [editorRef, run, locale],
  );

  // Keyed to the EDITOR's direction, exactly like `align` above — not to the
  // interface's. A Hebrew interface with an English message has an LTR editor,
  // and the icon drawn from the UI showed the opposite of what the button
  // does, on the one control whose whole job is to say which side.
  const [editorRtl, setEditorRtl] = useState(locale === "he");
  useEffect(() => {
    const ed = editorRef.current;
    if (ed) setEditorRtl(getComputedStyle(ed).direction === "rtl");
  });
  const AlignStartIcon = editorRtl ? AlignRight : AlignLeft;
  const AlignEndIcon = editorRtl ? AlignLeft : AlignRight;

  const tool = (
    key: string,
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    active = false,
    disabled = false,
  ) => (
    <button
      key={key}
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label}
      // The selection is the subject of every command here, so a tap must not
      // move focus out of the editor and collapse it.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors active:bg-black/10 disabled:opacity-40"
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

  const previewOpen = preview?.open ?? false;

  return (
    <>
      {/* The way out at the START, the actions at the END — the app's own bar
          order, so a person knows where to reach before they look. */}
      <div className="flex items-center gap-1 px-1.5 py-1.5">
        <button
          type="button"
          // Like every other control in this bar: the editor must keep focus.
          // Without this the ✕ took it, the keyboard went down with it, and
          // the person landed back in the chat having to tap the field again
          // — the same complaint as before the editor was unified, from a
          // different cause.
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClose}
          aria-label={t("common.close")}
          className="flex h-9 w-9 items-center justify-center rounded-full"
          style={{ color: "var(--fg)" }}
        >
          <X className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color: "var(--fg)" }}>
          {title}
        </div>
        {onAttach
          ? tool("attach", t("chat.attachFile"), onAttach, <Paperclip className="h-5 w-5" />)
          : null}
        {quote
          ? tool(
              "quote",
              quote.on ? t("chat.quoteOn") : t("chat.quoteOff"),
              quote.onToggle,
              <TextQuote className="h-5 w-5" />,
              // Lit when the quote is OFF, which is the state worth noticing:
              // on is the default and the quiet one, exactly as in the row.
              !quote.on,
            )
          : null}
        {preview
          ? tool(
              "preview",
              previewOpen ? t("chat.expanded.backToEdit") : t("chat.expanded.preview"),
              preview.onToggle,
              previewOpen ? <Pencil className="h-5 w-5" /> : <Eye className="h-5 w-5" />,
              previewOpen,
              // Nothing written yet: the preview would be a blank sheet of
              // paper under a heading that says this is how it will look.
              !previewOpen && (preview.disabled ?? false),
            )
          : null}
        {onSend ? (
          <button
            type="button"
            onClick={onSend}
            disabled={sendDisabled}
            aria-label={t("common.send")}
            className="flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            <Send className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {/* The toolbar. One scrolling row rather than a wrapping block: it keeps
          the page's height steady while writing, and a phone at a large system
          font scale cannot fit this many controls across. Gone in preview,
          where there is nothing to format. */}
      {!previewOpen && (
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
              () => (palette === "text" ? closePalette() : setPalette("text")),
              <Palette className="h-4 w-4" />,
              palette === "text",
            )}
            {tool(
              "hilite",
              t("chat.palette.hilite"),
              () => (palette === "hilite" ? closePalette() : setPalette("hilite")),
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
            {tool("a", t("chat.fmt.link"), addLink, <Link2 className="h-4 w-4" />, false, !hasSelection)}
            {tool(
              "x",
              t("chat.fmt.clear"),
              () => run("removeFormat"),
              <RemoveFormatting className="h-4 w-4" />,
            )}
            {activeSignatureBody(prefs)
              ? tool("sig", t("chat.fmt.signature"), insertSignature, <PenLine className="h-4 w-4" />)
              : null}
          </div>
          {/* The palette opens as a row of its own, under the button that asked
              for it: a popover would cover the words the colour is for. */}
          {palette && (
            <div
              className="m-fade flex items-center gap-1.5 overflow-x-auto px-2 pb-2"
              data-closing={paletteClosing || undefined}
            >
              {/* The way back. A highlight is the one mark here with no "off"
                  of its own — every swatch replaces the colour with another
                  colour, and `removeFormat` would take the bold and the size
                  with it. `transparent` is a real CSS colour and survives the
                  sanitizer, so this says exactly what it means: no highlight,
                  nothing else touched. */}
              {palette === "hilite" && (
                <button
                  type="button"
                  aria-label={t("chat.palette.none")}
                  title={t("chat.palette.none")}
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    run("hiliteColor", "transparent", true);
                    closePalette();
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
                  closePalette();
                }),
              )}
            </div>
          )}
        </div>
      )}

      {linkOpen && (
        <LinkSheet
          selectedText={linkText}
          onSubmit={(url) => run("createLink", url)}
          onClose={() => setLinkOpen(false)}
        />
      )}
    </>
  );
}
