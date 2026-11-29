# The long screenshot (scroll capture)

How a screen in this app becomes one the phone can photograph end to end —
"צילום גלילה" on Samsung, "Capture more" on a Pixel. Written for whoever has to
add it to another screen, or rebuild it after a refactor flattens it.

Short version: **do not implement the API. Make the document scroll.**

---

## What the phone is actually doing

Android 12 added a real API for the long screenshot
(`View.setScrollCaptureCallback`): the system searches the window for something
that scrolls, then asks it for strip after strip of pixels, scrolling as it
goes, and stitches one tall image. The framework answers that search by itself
for a `ListView`, a `RecyclerView`, and — since 12L — a **WebView whose own
document scrolls**.

One UI does NOT start there. Samsung runs its own engine first, which does not
use the API at all: it injects a drag into the app, screenshots, and stitches by
finding the overlap between consecutive frames, measuring how far the content
moved from `WebView.getScrollY()` (and, failing that, from a child view's
position). Only when its engine gives up does it fall back to the AOSP path, and
it tells the person so: *"Scroll capture not supported. Full page captured
instead."*

Both roads lead to the same question — **how far is this WebView's document
scrolled** — and a fixed-viewport shell whose lists scroll inside an overflow
div answers zero to it, forever.

## The shape that works

A screen that can be captured lets the **document** scroll:

- `useDocumentScroll()` puts `de-doc` on `<html>` while the screen is mounted
  (in the APK only — `isNativeShell()`), and stacks the bars that must stay on
  screen by setting each one's `top`, publishing the total as `--de-doc-head`.
  CSS cannot add up the heights of its own siblings, and those heights are not
  constants (a long title, the system font scale, a banner that comes and goes).
- `html.de-doc` in `globals.css` does the rest: the screen becomes as tall as
  its content, the scrolling box becomes ordinary content (`.doc-scroll`), and
  the bars and floating buttons become `position: fixed` (`.app-screen > header`,
  `[data-doc-bar]`, `.doc-fixed`, `.chat-footer`).
- Everything in the component that reads or moves the scroll asks `scroller()`,
  which is the document in this mode and the div in the browser. `scrollRef`
  stays the right thing to ask for ELEMENTS — the rows are inside it either way.

Nothing else is needed. The platform's own WebView support takes the capture
from there, with no code of ours in the path.

## Adding it to another screen

1. `const docScroll = useDocumentScroll();` and a `scroller()` beside the
   existing scroll ref (copy the one in `ChatScreen` or `ContactsScreen`).
2. Put `doc-scroll` on the scrolling box; mark every bar that must stay on
   screen under the header with `data-doc-bar`, in DOM order; put `doc-fixed` on
   anything positioned against the bottom of the screen (a FAB, a back-to-top
   button, a floating composer).
3. Replace `ref.current.scrollTop` / `.scrollHeight` / `.scrollTo` with
   `scroller()`. Leave `ref.current.querySelector` alone.
4. The box's `onScroll` does not fire in this mode — the page's does. Hoist the
   handler and add a `window` scroll listener while `docScroll` is on.
5. Anything that watches the scroll from a hook needs the same treatment.
   `usePullToReveal` takes an optional `scroller` for exactly this: the touches
   still land on the element, but its `scrollTop` is frozen at 0, and an
   overscroll pull that trusted it would fire from the middle of the list.
6. Scroll a target into view? It now lands under the fixed bars unless it has
   `scroll-margin-top` (see the `[data-mid]` rule in `globals.css`).

## What NOT to do, and why — all three were built and measured

- **A `ScrollCaptureCallback` of our own.** It works, and it is still the wrong
  answer: an explicit callback on a view REPLACES the platform's support instead
  of joining it, and One UI runs its own engine first regardless. The phone's
  log showed our callback answering perfectly (`offering 1063x1554`, session
  open, zero failed strips) in the same capture that told the user the feature
  was not supported.
- **Driving the injected drag ourselves** so Samsung's stitcher sees the overlap
  it needs. The measurement behind it was real — an injected 205px drag moved
  our list 508px, because a drag on a web scroller carries momentum — and the
  fix worked (`drove 345px, no fling`). Its engine still failed.
- **Reporting the page's scroll through `computeVerticalScrollOffset()`**, plus
  a transparent child view that moves with the page, to answer
  `Ignore detectedAreaWebView as scrollY is zero`. One UI reads neither. And
  `getScrollY()` must NOT be faked: Chromium reads it while drawing, so a lie
  there moves the pixels of the very capture it is for.

## Verifying it

The device log is the documentation for all of this — Samsung's engine narrates
every decision it makes:

```
adb logcat -s SmartCapture:* "[SmartCapture]_ScrollCaptureManager:*" DumbEmailNode:*
```

Names worth knowing in that stream: `ScrollableViewDetector` (which views it
considered), `ScrollableAreaDetector` (how it measured the scroll, and why it
gave up), `ScrollCaptureComposer` (`NO_OVERLAPPED_AREA` = its stitcher failed),
`requestRemoteScrollCaptureResult()` (it fell back to the AOSP path).

From the PC, what can be checked without touching the phone:

```
npm run de -- eval "JSON.stringify({cls:document.documentElement.className, docH:document.scrollingElement.scrollHeight, winH:innerHeight})"
```

`de-doc` on the root and a document taller than the window mean the shape is
right. The capture itself is a screenshot plus a tap on the phone, which is the
author's to run — an injected tap proves nothing about it.

See also: `lessons-learned.md` §16 for how this was found (five evidence-based
guesses cost more than one web search), and the `useDocumentScroll` header for
the per-screen cost.
