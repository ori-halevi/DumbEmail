"use client";

import { useEffect, useState } from "react";
import { useCallbackRef } from "@/components/util/useCallbackRef";
import { isNativeShell } from "@/lib/client/shell";
import {
  nativeRegister,
  nativeRegisterBottomGuard,
  nativeResetForScreen,
} from "@/lib/client/native-back";

// Make the device/browser Back button feel native.
//
// The app's SCREEN hierarchy already lives in the browser history: we only ever
// push going DOWN the spine (inbox → a contact's topics → a chat → …), so the
// natural browser Back — a plain history pop — walks straight back UP it, to the
// same place every time. We deliberately DON'T intercept Back for route changes;
// letting the browser pop its own (already hierarchical) stack is exactly what
// stops Back landing somewhere random or walking off the app.
//
// We only step in for things that AREN'T route changes and so have no history
// entry of their own to pop:
//   • open overlays (sheets / menus / popovers / dialogs)  → useBackClose
//   • transient in-screen modes (search box, multi-select) → useBackClose
//   • the root inbox's "press Back again to exit" confirm   → useExitConfirm
// Each open overlay/mode parks its OWN throwaway history entry (a tagged
// "sentinel") so a Back is caught and that one overlay/mode closes instead of the
// page navigating. Stack three modals → three sentinels → three Backs peel them
// one at a time, the topmost first; once they're gone, the next Back is a normal
// native pop up the spine again. Giving every overlay its own entry (rather than
// sharing one and re-pushing from inside the popstate handler) is what makes
// nested modals close deterministically on mobile and under rapid Back-mashing.
//
// The subtlety this module exists to get right: the popstate listener is module-
// global, so once a screen arms a sentinel (e.g. the root) its listener stays
// attached after you navigate down — and would then wrongly fire on the plain
// route Backs of the screens below, sending you somewhere unexpected or off the
// app. So every route screen calls resetForScreen() on mount to drop any stale
// listener/guard the screen it came from left armed; native Back then flows
// cleanly. (This was the real cause of "Back from a sub-screen exits the app".)

// An overlay's Back handler. Return "keep" to mean "I handled Back by stepping
// back one internal level and I'm STILL open" (e.g. a sheet's sub-view → its main
// view) — anything else (void) means "I closed". That return lets onPop drop a
// closed overlay synchronously instead of guessing from async React state, which
// is what avoids leaving a stale "dead" sentinel behind.
type Handler = () => void | "keep";

// What the root's bottom-of-stack guard decides when a Back reaches it with
// nothing else open:
//  - "stay": swallow this Back and keep guarding (the first exit-press → hint)
//  - "exit": let the app actually leave (the confirmed second press)
type BottomAction = "stay" | "exit";
type BottomGuard = () => BottomAction;

// A marker we stamp into history.state so we can recognise our own sentinel entry
// (e.g. when a Back lands us back onto one) and reuse it instead of stacking up
// redundant same-URL entries.
const TAG = "__dumbBack";

// Module-level so every overlay shares one ordered stack and the single root
// guard, with one popstate listener between them.
const stack: Handler[] = [];
let bottomGuard: BottomGuard | null = null;
// Called when a HIGHER-priority Back (an overlay, a transient mode, or the inbox's
// tab→"all" switch) handles the press instead of the bottom guard. It lets the
// root's exit-confirm restart its "press again to exit" countdown: a Back that did
// something else is never the first of a deliberate two-press exit.
let bottomGuardInterrupted: (() => void) | null = null;
// Whether our popstate listener is currently attached. It is attached only while
// something of ours (an overlay, a transient mode, or the root guard) has a
// sentinel parked on top waiting to absorb the next Back — never during plain
// spine navigation, so native Back is left untouched there.
let listening = false;

function onSentinelEntry(): boolean {
  return typeof window !== "undefined" && !!window.history.state?.[TAG];
}

// A pending next-tick check that a sentinel actually got parked (see scheduleEnsure).
let ensureTimer: ReturnType<typeof setTimeout> | null = null;

function attach() {
  if (!listening) {
    window.addEventListener("popstate", onPop);
    listening = true;
  }
}

function detach() {
  if (listening) {
    window.removeEventListener("popstate", onPop);
    listening = false;
  }
  if (ensureTimer != null) {
    clearTimeout(ensureTimer);
    ensureTimer = null;
  }
}

// Belt-and-suspenders for mobile browsers / PWAs, which sometimes silently DROP a
// pushState issued from inside a popstate handler. Every re-arm that can run inside
// onPop schedules this: on the very next tick (outside the popstate call stack,
// where pushState is reliable) it checks that a sentinel is actually on top and
// re-pushes if it vanished. Without it, a dropped re-arm leaves the next Back with
// nothing to absorb, so it leaks to real navigation and ejects the user — the
// long-standing "Back kicks me out of the main screen" report. Idempotent: a no-op
// whenever the synchronous push already stuck (i.e. on every desktop browser), so
// it can never change behaviour where things already work.
function scheduleEnsure() {
  if (ensureTimer != null) return;
  ensureTimer = setTimeout(() => {
    ensureTimer = null;
    if (listening && (stack.length > 0 || bottomGuard) && !onSentinelEntry()) {
      window.history.pushState({ ...(window.history.state ?? {}), [TAG]: true }, "");
    }
  }, 0);
}

function pushSentinel() {
  window.history.pushState({ ...(window.history.state ?? {}), [TAG]: true }, "");
}

// Open-time / "still open" arm: park a DEDICATED sentinel for this registration,
// even if we're already sitting on another overlay's sentinel. That's the crux of
// nested modals: N stacked overlays then own N history entries, so each native
// Back pops exactly ONE of them — deterministically, and WITHOUT us having to
// re-push a sentinel from inside the popstate handler (which is unreliable on
// mobile browsers/PWAs and under rapid Back-mashing, and was what let a Back leak
// through to real navigation and eject the user).
function armNew() {
  attach();
  pushSentinel();
  scheduleEnsure();
}

// Re-arm after a pop, or the root guard: only park a sentinel if we're NOT already
// on one. After popping the top overlay we normally land on the overlay-below's
// sentinel (already there) and must not stack a duplicate; at the root we land on
// the real route and do need a fresh one.
function arm() {
  attach();
  if (!onSentinelEntry()) pushSentinel();
  scheduleEnsure();
}

function onPop() {
  // Our listener fired, so one of our sentinels was on top and just got consumed.
  detach();

  const top = stack[stack.length - 1];
  if (top) {
    // A higher-priority Back is being handled (closing an overlay, leaving a mode,
    // or returning to the "all" tab) — so the root's exit countdown restarts. This
    // press is NOT the first of a two-press exit; the user must still press twice
    // from "all", even right after the Back that brought them there.
    bottomGuardInterrupted?.();
    if (top() === "keep") {
      // Stepped back one internal level and still open → re-park ITS OWN sentinel.
      // We consumed it on the way in here, and the overlay is still the top, so it
      // needs a dedicated entry again (the overlay below, if any, keeps its own
      // beneath us). armNew always pushes, so a nested "keep" never ends up sharing
      // a sentinel with the overlay below it.
      armNew();
    } else {
      // The overlay closed. Drop it from the stack NOW (synchronously) — its own
      // unmount will try to splice again, harmlessly. We do NOT push a new sentinel
      // here: if another overlay is still open, ITS sentinel is already the entry
      // right beneath us (each overlay parks its own at open time), so we just keep
      // listening for it. Only the root guard, with no overlays left, needs a fresh
      // sentinel parked on the bare route.
      const i = stack.lastIndexOf(top);
      if (i !== -1) stack.splice(i, 1);
      if (stack.length > 0) attach(); // next overlay's sentinel is already beneath us
      else if (bottomGuard) arm(); // root guard on the bare route → park one
      else detach(); // nothing left → no sentinel; Back is native up the spine.
    }
    return;
  }

  if (bottomGuard) {
    const action = bottomGuard();
    if (action === "stay") arm(); // first press: show the hint, keep guarding
    else {
      // "exit": the confirmed second press at the root — actually leave. We're
      // detached and didn't re-arm, so this pops the app's entry and the site/PWA
      // closes.
      detach();
      window.history.back();
    }
    return;
  }

  // A leftover sentinel from an overlay that was closed via its ✕ (a UI close
  // deliberately doesn't pop history). We're already detached, so just let this
  // Back stand — it consumed the stale entry and the user's NEXT Back is a clean
  // native pop up the spine. We deliberately do NOT history.back() from in here:
  // navigating from inside a popstate handler is unreliable and was the thing
  // ejecting people from the app.
  detach();
}

function register(handler: Handler): () => void {
  stack.push(handler);
  armNew(); // dedicated sentinel per overlay — see armNew (this is what fixes nested modals)
  return () => {
    const i = stack.lastIndexOf(handler);
    if (i !== -1) stack.splice(i, 1);
  };
}

function registerBottomGuard(guard: BottomGuard, onInterrupted?: () => void): () => void {
  bottomGuard = guard;
  bottomGuardInterrupted = onInterrupted ?? null;
  arm();
  return () => {
    if (bottomGuard === guard) {
      bottomGuard = null;
      bottomGuardInterrupted = null;
    }
  };
}

// Drop any sentinel/guard the PREVIOUS screen left armed, so this screen starts
// clean and its plain route Backs aren't intercepted by a stale listener. Called
// by every route screen on mount (useScreenBack for sub-screens below the root,
// useExitConfirm at the root). This is what keeps native Back working up the
// spine — without it the root's listener would still be attached on a sub-screen
// and a Back there would mis-fire (and could leave the app).
function resetForScreen() {
  detach();
  bottomGuard = null;
}

// Test-only handle on the internals so the back-button algorithm can be driven
// headlessly (no React, no browser) — see scripts/backclose-selftest.ts. The app
// never touches this; `register`/`registerBottomGuard` are exactly what the hooks
// call, and `onSentinelEntry`/the module stack are what they mutate.
export const __backTest = { register, registerBottomGuard, resetForScreen, stackLen: () => stack.length };

// `open` defaults to true for the common case where the overlay component is
// mounted only while open (mount == open). Components that stay mounted and
// toggle an overlay via state pass the boolean so registration follows it.
export function useBackClose(handler: Handler, open = true) {
  const stable = useCallbackRef(handler);
  useEffect(() => {
    if (!open) return;
    // Inside the Android app Back is a real event handed to us before anything
    // happens, so the whole sentinel apparatus above is unnecessary there — the
    // native path registers the same handler against the same priority order
    // and simply gets asked. See [@/lib/client/native-back].
    return isNativeShell() ? nativeRegister(stable) : register(stable);
  }, [open, stable]);
}

// Every route screen BELOW the root inbox calls this on mount. It intentionally
// does NOT intercept Back — sub-screens rely on the native history pop to walk
// back up the spine, which is deterministic and never leaves the app mid-spine.
// Its whole job is to clear the stale listener/guard left by the screen we came
// from (see resetForScreen / the module header).
export function useScreenBack() {
  useEffect(() => {
    // On the native path there is nothing armed to go stale — this only clears
    // a bottom guard that outlived its screen.
    if (isNativeShell()) nativeResetForScreen();
    else resetForScreen();
  }, []);
}

// Root inbox "press Back again to exit" guard. While mounted, the first Back at
// the app root (nothing else open) is swallowed and `prompting` flips true (show
// a hint); a second Back within `windowMs` lets the app actually exit. Returns
// whether the hint should currently be shown.
// `enabled` lets the root opt out of the guard — used by the desktop multi-pane
// shell, where the inbox is just the leading pane (not a full screen) and Back is
// the browser's own button: intercepting it to "press again to exit" would hijack
// normal back-navigation out of the tab. When disabled it registers nothing and
// always reports no hint.
export function useExitConfirm(windowMs = 2000, enabled = true): boolean {
  const [prompting, setPrompting] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const native = isNativeShell();
    // Clear whatever the screen we came from left armed.
    if (native) nativeResetForScreen();
    else resetForScreen();
    let pending = false;
    let promptedAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reset = () => {
      pending = false;
      setPrompting(false);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const guard: BottomGuard = () => {
      const now = Date.now();
      // Only a DELIBERATE second press exits: it must be the second one AND come a
      // human beat after the hint (>250ms). A near-instant repeat is a synthetic /
      // echoed popstate from the same gesture, never a real intent to leave — so we
      // keep guarding (re-show the hint) instead of exiting. This is what stops a
      // single Back from ever walking off the app.
      if (pending && now - promptedAt > 250) {
        reset();
        return "exit"; // confirmed second press → allow exit
      }
      pending = true;
      promptedAt = now;
      setPrompting(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(reset, windowMs);
      return "stay"; // first press (or an echo) → stay, show the hint
    };
    // Pass `reset` as the interrupt callback: whenever a higher-priority Back is
    // handled (overlay/mode/tab→"all"), the countdown restarts, so exiting always
    // takes two fresh presses on the "all" tab — even right after a tab switch.
    const unregister = native
      ? nativeRegisterBottomGuard(guard, reset)
      : registerBottomGuard(guard, reset);
    return () => {
      unregister();
      if (timer) clearTimeout(timer);
    };
  }, [windowMs, enabled]);
  return prompting;
}
