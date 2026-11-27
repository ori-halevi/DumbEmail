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
import { useBackClose } from "@/components/util/useBackClose";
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
  let n: Node | null = node;
  while (n && n !== within) {
    if (n instanceof HTMLElement && n.tagName === tag) return n;
    n = n.parentNode;
  }
  return null;
}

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

export function SelectionFormatBar({
  editorRef,
  onChange,
}: {
  /** The contentEditable this bar formats. */
  editorRef: React.RefObject<HTMLElement | null>;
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
  // In the APK this bar does NOT come up by itself: Android already draws its
  // own toolbar around a selection, and a second one beside it is the thing
  // this design is getting rid of. There, the system toolbar carries one item
  // of ours ("עיצוב"), and THAT is what arms this bar. On the web, where no
  // system toolbar exists, a selection arms it directly.
  const [native, setNative] = useState(false);
  useEffect(() => setNative(hasNativeChannel()), []);

  /** Read the live selection: where it is, and what it already carries. */
  const read = useCallback(() => {
    const editor = editorRef.current;
    const sel = typeof window === "undefined" ? null : window.getSelection();
    if (!editor || !sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setAnchor(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) {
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
    const node = sel.focusNode;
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

  // Back/Escape drop the selection, which dismisses the bar through the same
  // path as tapping elsewhere — nothing else needs to know about it.
  const clear = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setAnchor(null);
  }, []);
  useBackClose(clear, !!anchor);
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
      if (!editor || !sel || sel.rangeCount === 0) return;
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

  const addLink = useCallback(() => {
    if (marks.link) {
      exec("unlink");
      return;
    }
    const url = window.prompt(t("chat.linkPrompt"), "https://");
    if (url && url.trim()) exec("createLink", url.trim());
  }, [marks.link, exec, t]);

  // "Regular" means plain, so it has to undo the structure too — removeFormat
  // knows about bold/italic/colour but leaves a link, a <code> and a quote
  // exactly where they were.
  const clearFormatting = useCallback(() => {
    const editor = editorRef.current;
    const sel = window.getSelection();
    document.execCommand("removeFormat");
    document.execCommand("unlink");
    if (editor && sel) {
      let code = closestTag(sel.focusNode, "CODE", editor);
      while (code) {
        unwrap(code);
        code = closestTag(window.getSelection()?.focusNode ?? null, "CODE", editor);
      }
      if (closestTag(window.getSelection()?.focusNode ?? null, "BLOCKQUOTE", editor)) {
        document.execCommand("outdent");
      }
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
  // Registered here because this is where the editor and the commands already
  // live, and only on the native shell, so the web keeps no global it never
  // calls.
  useEffect(() => {
    if (!native) return;
    const w = window as unknown as { __deFormat?: (command: string) => void };
    w.__deFormat = (command: string) => {
      if (command === "mono") toggleWrap("CODE");
      else if (command === "link") addLink();
      else if (command === "clear") clearFormatting();
      else exec(command);
    };
    return () => {
      delete w.__deFormat;
    };
  }, [native, exec, toggleWrap, addLink, clearFormatting]);

  if (!mounted || !anchor || native) return null;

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

  return createPortal(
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
}
