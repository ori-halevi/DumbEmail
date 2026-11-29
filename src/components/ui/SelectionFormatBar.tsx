"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bold,
  Code,
  Italic,
  Link2,
  RemoveFormatting,
  Strikethrough,
  Underline,
} from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { LinkSheet } from "@/components/ui/LinkSheet";
import { rangeInside, restoreRange } from "@/components/util/editor-range";
import { hasNativeChannel } from "@/lib/client/native-channel";

// The chat-grade formatting bar: it appears when text inside the composer is
// SELECTED, and nowhere else.
//
// TWO SHELLS, TWO SURFACES, ONE SET OF COMMANDS. On the web this component IS
// the surface — a popover over the selection, because a browser page has no
// other way to offer anything there. In the APK it renders nothing: Android
// draws its own selection toolbar, no web API can add to it or suppress it,
// and a second bar floating beside the system's was the thing this design set
// out to remove. There the seven marks are real items inside the system menu
// (FormatWebView.java), and all this file provides is `window.__deFormat`, the
// one global they call. The commands below are shared by both.
//
// WHY A SELECTION BAR AND NOT A TOOLBAR. A permanent toolbar above the composer
// says "this is a document editor" every time you open a chat, and the one it
// replaced here was worse than that: it was a sticky preference, so whoever
// opened it once had it open in every conversation forever, colour swatches and
// all. Formatting a word is a thing you do TO a word you have already chosen —
// which is exactly when a selection exists. Telegram and WhatsApp both work
// this way, and it is the shape people already know.
//
// WHAT IS IN IT, AND WHY NOTHING ELSE. Bold, italic, underline, strikethrough,
// mono, link, and "regular" (back to plain). That is Telegram's set minus the
// two it cannot honestly keep, and it is the ceiling on purpose: everything in
// it is carried by real email in a tag the recipient's mail client already
// renders (<b> <i> <u> <s> <code> <a>), and none of it trips the "rich mail"
// test that puts a message on the white paper canvas — so a chat message keeps
// looking like a chat message in the bubble. Colours, highlights, fonts and
// alignment are a different act of writing; they live in the letter composer,
// behind a button that says so.
//
// NO SPOILER. Email has no way to carry "tap to reveal" — the recipient would
// see the text, or a black rectangle they can select and read. A feature that
// only works on our own screen is the thing this app does not do (see the first
// law in CLAUDE.md, and the reactions that were removed for it).
//
// NO QUOTE, which is subtler and was found by using it. <blockquote> is not a
// missing tag in email, it is an OCCUPIED one: it is how every client marks the
// reply history, and splitQuotedHtml cuts a body at the FIRST blockquote (see
// HTML_MARKERS in lib/mail/quote.ts). A quote mark in the middle of a message
// therefore swallows everything after it into the collapsed "quoted" card —
// here, and in Gmail on the other side. Teaching the splitter to tell an
// author's quote from a reply's would put every incoming mail at risk to win
// one button, and a <div> with a border would be a quote that isn't one.

/** Which marks the current selection already carries — drives the active look. */
interface Marks {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  mono: boolean;
  link: boolean;
}

const NO_MARKS: Marks = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  mono: false,
  link: false,
};

/** The nearest ancestor of the selection with this tag, within the editor. */
function closestTag(node: Node | null, tag: string, within: HTMLElement): HTMLElement | null {
  // The bound is a CONTAINMENT test, not "walk up until we meet it". A node
  // that is not inside the editor at all — a selection in some other field, or
  // an element that was just detached from the document — never meets `within`
  // on the way up, so the walk would climb to the document and answer about
  // something that is not ours. That is not theoretical: clearFormatting
  // unwraps whatever this returns, and an unwrap of a detached <code> makes no
  // progress, so the same element came back for ever and the loop hung the
  // main thread.
  if (!node || !within.contains(node)) return null;
  let n: Node | null = node;
  while (n && n !== within) {
    if (n instanceof HTMLElement && n.tagName === tag) return n;
    n = n.parentNode;
  }
  return null;
}

/**
 * The live selection — but only when it really is inside this editor.
 *
 * Every command goes through this first. On the web the bar is only on screen
 * when a selection inside the composer put it there, so the question looks
 * settled; in the APK it is not, because the marks live in the SYSTEM's
 * selection menu, which comes up for any selectable text in the app — a
 * received message, a search field, a contact's name. Two of the commands
 * (mono and "regular") edit the DOM directly rather than through
 * execCommand's own editability check, so without this a mark tapped over a
 * received bubble would really wrap text React owns, and React would later
 * throw trying to remove a node that had moved.
 */
/** Replace an element with its own children, keeping them selected. */
function unwrap(el: HTMLElement): void {
  const parent = el.parentNode;
  if (!parent) return;
  const range = document.createRange();
  const first = el.firstChild;
  const last = el.lastChild;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
  if (first && last) {
    range.setStartBefore(first);
    range.setEndAfter(last);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
}

/** One editor's commands, as the bridge sees them. */
interface Registration {
  editor: () => HTMLElement | null;
  run: (command: string) => void;
}

// Every mounted bar, in no particular order — the selection picks the winner.
const registrations = new Set<Registration>();

/**
 * Install `window.__deFormat` once, for Android's selection menu to call.
 *
 * The gate lives here: Android offers our items for ANY selection in the app,
 * so a mark tapped over a received message, in a search field, or in a chat
 * with no composer at all finds no editor and stops — silently, because the
 * person asked the system's menu, not us, and an error about it would be
 * noise.
 */
function installFormatBridge(): void {
  const w = window as unknown as { __deFormat?: (command: string) => void };
  if (w.__deFormat) return;
  w.__deFormat = (command: string) => {
    for (const entry of registrations) {
      if (rangeInside(entry.editor())) {
        entry.run(command);
        return;
      }
    }
  };
}

export function SelectionFormatBar({
  editorRef,
  onChange,
  commandsOnly = false,
}: {
  /** The contentEditable this bar formats. */
  editorRef: React.RefObject<HTMLElement | null>;
  /**
   * Install the commands, draw nothing — for a surface that already has a
   * toolbar of its own (the letter). Android still offers the seven marks for
   * any selection in the app, and without a registration pointing at the
   * editor the person is actually writing in, tapping one would do nothing at
   * all. A popover on top of a visible toolbar is the duplication this whole
   * design removed, so the web side stays silent here.
   */
  commandsOnly?: boolean;
  /** Called after any command — the host recomputes "is the composer empty" and
   *  schedules a draft save, exactly as it does for a keystroke. */
  onChange?: () => void;
}) {
  const t = useT();
  const barRef = useRef<HTMLDivElement | null>(null);
  // The selection's rectangle, in viewport coordinates. Non-null = there is
  // something selected inside the editor, which is the bar's whole trigger.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // In the APK this bar does not come up at all: Android already draws its own
  // toolbar around a selection, the seven marks are items inside THAT menu
  // (FormatWebView.java), and a second bar beside the system's is the thing
  // this design set out to remove. On the web, where no system toolbar exists,
  // a selection brings this one up directly.
  const [native, setNative] = useState(false);
  useEffect(() => setNative(hasNativeChannel()), []);

  /** Read the live selection: where it is, and what it already carries. */
  const read = useCallback(() => {
    const editor = editorRef.current;
    const range = rangeInside(editor);
    if (!editor || !range) {
      setAnchor(null);
      return;
    }
    // A range spanning a line break reports a zero-size box in some engines;
    // the first client rect is still the start of the selection.
    let rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      const first = range.getClientRects()[0];
      if (!first) {
        setAnchor(null);
        return;
      }
      rect = first;
    }
    setAnchor(rect);
    const state = (cmd: string) => {
      try {
        return document.queryCommandState(cmd);
      } catch {
        return false;
      }
    };
    const node = window.getSelection()?.focusNode ?? null;
    setMarks({
      bold: state("bold"),
      italic: state("italic"),
      underline: state("underline"),
      strike: state("strikeThrough"),
      mono: !!closestTag(node, "CODE", editor),
      link: !!closestTag(node, "A", editor),
    });
  }, [editorRef]);

  // Track the selection, and follow it when the view moves.
  //
  // Positioned by hand rather than through useFloating, which anchors to an
  // ELEMENT and measures once: a text selection has no element, and its box
  // moves as soon as a command reflows the line. Scrolling REPOSITIONS here
  // instead of dismissing, because on touch the selection (and the system's own
  // copy/paste bar) survives a scroll — a bar that vanished instead would be
  // the one thing on screen that did.
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    document.addEventListener("selectionchange", schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
    };
  }, [read]);

  // Place the bar once it has a size: BELOW the selection by preference, which
  // is the opposite of this app's other popovers on purpose. Android puts its
  // own cut/copy/paste toolbar above the selection, and two bars in the same
  // place means one of them is unreachable. When there is no room below — the
  // common case for a selection in the composer, with the keyboard right under
  // it — it flips above. The bottom bound is the VISUAL viewport, so "no room"
  // accounts for the keyboard rather than the full window height.
  useEffect(() => {
    const bar = barRef.current;
    if (!anchor || !bar) {
      setCoords(null);
      return;
    }
    const box = bar.getBoundingClientRect();
    const gap = 8;
    const pad = 8;
    const vv = window.visualViewport;
    const viewTop = vv?.offsetTop ?? 0;
    const viewBottom = viewTop + (vv?.height ?? window.innerHeight);
    let top = anchor.bottom + gap;
    if (top + box.height > viewBottom - pad) top = anchor.top - gap - box.height;
    top = Math.max(viewTop + pad, Math.min(top, viewBottom - box.height - pad));
    let left = anchor.left + anchor.width / 2 - box.width / 2;
    left = Math.max(pad, Math.min(left, window.innerWidth - box.width - pad));
    setCoords({ top, left });
  }, [anchor]);

  // Escape drops the selection, which dismisses the bar through the same path
  // as tapping elsewhere — nothing else needs to know about it.
  //
  // NOT useBackClose, although every other floating thing in the app uses it.
  // That hook parks a dedicated history entry per registration and its cleanup
  // only drops the handler, so the entry stays behind. An overlay opens a few
  // times a session and the extra Back press is the accepted price; a text
  // selection appears and disappears dozens of times while writing one
  // message, which turns the same price into a handful of dead Back presses
  // before Back leaves the chat. A selection is not a screen, and Back should
  // mean here what it means everywhere else — in the APK it never armed
  // anyway, because there this bar does not come up at all.
  const clear = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setAnchor(null);
  }, []);
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") clear();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [anchor, clear]);

  /** After any command: tell the host, and re-read the (possibly moved) selection. */
  const settle = useCallback(() => {
    editorRef.current?.focus();
    onChange?.();
    read();
  }, [editorRef, onChange, read]);

  // styleWithCSS=false so bold/italic emit <b>/<i> tags instead of inline
  // styles — tags survive the sanitizer on the way back in, and an inline
  // `color:`-shaped style would also drag the message onto the paper canvas.
  const exec = useCallback(
    (command: string, value?: string) => {
      try {
        document.execCommand("styleWithCSS", false, "false");
      } catch {
        /* not every engine exposes this */
      }
      document.execCommand(command, false, value);
      settle();
    },
    [settle],
  );

  /** Wrap the selection in a tag, or unwrap it if it is already inside one. */
  const toggleWrap = useCallback(
    (tag: "CODE") => {
      const editor = editorRef.current;
      const sel = window.getSelection();
      if (!editor || !sel || !rangeInside(editor)) return;
      const existing = closestTag(sel.focusNode, tag, editor);
      if (existing) {
        unwrap(existing);
        settle();
        return;
      }
      const range = sel.getRangeAt(0);
      const el = document.createElement(tag.toLowerCase());
      try {
        range.surroundContents(el);
      } catch {
        // surroundContents refuses a range that only partially covers a node
        // (half of a bold run, or a selection crossing a line). Extracting is
        // allowed there, and the result can nest a block inside <code> — which
        // renders fine and is in the sanitizer's allowlist, so it travels.
        el.appendChild(range.extractContents());
        range.insertNode(el);
      }
      const after = document.createRange();
      after.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(after);
      settle();
    },
    [editorRef, settle],
  );

  // The selection is saved BEFORE the sheet opens and put back before the
  // command runs.
  //
  // In the APK this is reached from Android's own selection menu, and whatever
  // opens next takes window focus — which ends the action mode and, as
  // FormatWebView's own comment records, collapses the selection and drops the
  // editor's focus. The command would then have nothing to link: either nothing
  // happens, or the anchor lands on the caret instead of the words. That was
  // true of window.prompt and is equally true of our own sheet's autofocused
  // field, so the range is still kept by hand — the difference is that the
  // interruption is now ours, and the restore sits on a path we control.
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState("");
  // The href already on the selection, so EDITING a link starts from the
  // address it has rather than from an empty field (null = adding a new one).
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const linkRange = useRef<Range | null>(null);
  const addLink = useCallback(() => {
    const editor = editorRef.current;
    const range = rangeInside(editor);
    linkRange.current = range?.cloneRange() ?? null;
    setLinkText(range?.toString() ?? "");
    const sel = window.getSelection();
    const anchor = editor ? closestTag(sel?.focusNode ?? null, "A", editor) : null;
    setLinkUrl(anchor ? anchor.getAttribute("href") ?? "" : null);
    setLinkOpen(true);
  }, [editorRef]);
  const applyLink = useCallback(
    (url: string) => {
      restoreRange(editorRef.current, linkRange.current);
      exec("createLink", url);
      linkRange.current = null;
    },
    [exec, editorRef],
  );
  const dropLink = useCallback(() => {
    restoreRange(editorRef.current, linkRange.current);
    exec("unlink");
    linkRange.current = null;
  }, [exec, editorRef]);

  // "Regular" means plain, so it has to undo the structure too — removeFormat
  // knows about bold/italic/colour but leaves a link, a <code> and a quote
  // exactly where they were.
  const clearFormatting = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !rangeInside(editor)) return;
    document.execCommand("removeFormat");
    document.execCommand("unlink");
    // Bounded, and the bound is the point: each turn is supposed to remove one
    // <code> from around the selection, but "removed" only holds if the element
    // had a parent to be removed from. A counted loop cannot hang however the
    // DOM answers, and nothing a person can type nests code eight deep.
    for (let i = 0; i < 8; i++) {
      const code = closestTag(window.getSelection()?.focusNode ?? null, "CODE", editor);
      if (!code) break;
      unwrap(code);
    }
    if (closestTag(window.getSelection()?.focusNode ?? null, "BLOCKQUOTE", editor)) {
      document.execCommand("outdent");
    }
    settle();
  }, [editorRef, settle]);

  // ── The APK's way in ───────────────────────────────────────────────────────
  //
  // Inside the app this component renders NOTHING: Android already draws a
  // toolbar around a selection, and the seven marks are items inside THAT one
  // (see FormatWebView.java). What stays is the commands, reached by name —
  // native code cannot import a React callback, so it calls one global.
  //
  // The editor is chosen by the SELECTION, not by who registered last. There
  // can be more than one editor mounted (the letter opens over the chat and
  // both register), and the first attempt at this stacked the global and
  // restored it on unmount — which looked right and was not: the chat's own
  // registration is rebuilt on every render of the chat screen, so it kept
  // reclaiming the global from the letter sitting on top of it, and a mark
  // tapped in the letter did nothing. Asking which editor the selection is
  // actually in cannot go stale, needs no ordering, and is also the honest
  // question: the system menu came up around some words, and those words
  // belong to exactly one editor.
  useEffect(() => {
    if (!native) return;
    const entry: Registration = {
      editor: () => editorRef.current,
      run: (command: string) => {
        if (command === "mono") toggleWrap("CODE");
        else if (command === "link") addLink();
        else if (command === "clear") clearFormatting();
        else exec(command);
      },
    };
    registrations.add(entry);
    installFormatBridge();
    return () => {
      registrations.delete(entry);
    };
  }, [native, editorRef, exec, toggleWrap, addLink, clearFormatting]);

  // The link sheet is raised BY a command, so it has to survive the early
  // return below: in the APK this component draws nothing at all (Android draws
  // the selection menu and the commands arrive over __deFormat), and a sheet
  // that only rendered alongside the web toolbar would never appear on the
  // phone — which is the shell that matters most.
  const linkSheet = linkOpen ? (
    <LinkSheet
      selectedText={linkText}
      initialUrl={linkUrl}
      onSubmit={applyLink}
      onRemove={marks.link ? dropLink : undefined}
      onClose={() => {
        setLinkOpen(false);
        linkRange.current = null;
      }}
    />
  ) : null;

  if (commandsOnly || !mounted || !anchor || native) return linkSheet;

  const item = (
    key: string,
    label: string,
    active: boolean,
    onClick: () => void,
    icon: React.ReactNode,
  ) => (
    <button
      key={key}
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      // Both, and on pointerdown: a tap must not move focus or collapse the
      // selection the command is about to act on, and touch in a WebView does
      // not reliably produce the mousedown the old toolbar relied on.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex h-9 w-9 items-center justify-center rounded-lg transition-colors active:bg-black/10"
      style={{
        color: active ? "var(--accent)" : "var(--fg)",
        background: active ? "color-mix(in srgb, var(--accent) 14%, transparent)" : undefined,
      }}
    >
      {icon}
    </button>
  );

  const bar = createPortal(
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t("chat.fmt.bar")}
      // Capped to the viewport, and the buttons shrink to fit inside that cap
      // rather than the row growing past it. Eight targets at the system font
      // scale (1.3 on the device this was measured on) come to more than a
      // phone is wide, and the overflow lands on the FIRST item — bold, the one
      // most likely to be reached for — hanging off the screen edge with the
      // clamp unable to help, because there is no position at which an
      // over-wide row fits.
      className="m-pop fixed z-[90] flex max-w-[calc(100vw-1rem)] items-center gap-0.5 rounded-xl p-1 shadow-lg"
      style={{
        top: coords?.top ?? 0,
        left: coords?.left ?? 0,
        // Hidden for the frame before it has been measured, so it never flashes
        // at the wrong place (the same contract as useFloating's panels).
        visibility: coords ? "visible" : "hidden",
        background: "var(--chat-panel)",
        border: "1px solid var(--border)",
      }}
    >
      {item("b", t("chat.fmt.bold"), marks.bold, () => exec("bold"), <Bold className="h-4 w-4" />)}
      {item("i", t("chat.fmt.italic"), marks.italic, () => exec("italic"), <Italic className="h-4 w-4" />)}
      {item("u", t("chat.fmt.underline"), marks.underline, () => exec("underline"), <Underline className="h-4 w-4" />)}
      {item("s", t("chat.fmt.strike"), marks.strike, () => exec("strikeThrough"), <Strikethrough className="h-4 w-4" />)}
      {item("m", t("chat.fmt.mono"), marks.mono, () => toggleWrap("CODE"), <Code className="h-4 w-4" />)}
      {item("a", t("chat.fmt.link"), marks.link, addLink, <Link2 className="h-4 w-4" />)}
      <span className="mx-0.5 h-5 w-px" style={{ background: "var(--border)" }} aria-hidden />
      {item("x", t("chat.fmt.clear"), false, clearFormatting, <RemoveFormatting className="h-4 w-4" />)}
    </div>,
    document.body,
  );

  return (
    <>
      {bar}
      {linkSheet}
    </>
  );
}
