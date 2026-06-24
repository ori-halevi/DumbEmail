"use client";

import { useEffect, useState } from "react";
import { useCallbackRef } from "@/components/util/useCallbackRef";

// Route the device/browser Back button to whatever overlay is open, so Back
// closes it (or steps back one level inside it) — the native-app feel — instead
// of navigating away from the page or leaving the site. The handler you pass
// should mirror the overlay's own Back/Close affordance.
//
// How it works: while any overlay is open (or the root exit-guard is armed) we
// keep ONE throwaway history entry (the "sentinel"), tagged in history.state.
// Each Back press consumes it, runs the top-most overlay's handler, then re-arms
// a fresh sentinel if anything is still open. Overlays nest correctly (Back peels
// them off one at a time).
//
// Closing via the UI (X / tap-outside / Esc / a route change) just drops the
// handler from the stack and deliberately never touches history — so a close
// that ALSO navigates (e.g. a profile-menu row that routes elsewhere) is never
// disturbed by a stray history.back(). The leftover sentinel carries the current
// URL, so the only cost is that one Back press right after a UI-close may land on
// the same screen before continuing — never a wrong screen, never an early exit.

type Handler = () => void;
// Returns true to "stay" (re-arm and keep intercepting), false to allow the exit.
type ExitGuard = () => boolean;

// A marker we stamp into history.state so we can recognise our own sentinel entry
// after a route navigation buried it and a Back landed us back on it — letting us
// re-adopt it instead of stacking up redundant same-URL entries.
const TAG = "__dumbBack";

// Module-level so every overlay in the app shares one ordered stack + one
// sentinel, with a single bottom-most exit guard for the root screen.
const stack: Handler[] = [];
let exitGuard: ExitGuard | null = null;
let sentinel = false;

function onSentinelEntry(): boolean {
  return typeof window !== "undefined" && !!window.history.state?.[TAG];
}

function onPop() {
  sentinel = false;
  window.removeEventListener("popstate", onPop);

  // Landed back ONTO a sentinel entry (returning to a screen that owns one via a
  // route Back) — not an exit gesture. Re-adopt it so the next Back is still
  // caught, without pushing a duplicate.
  if (onSentinelEntry()) {
    arm();
    return;
  }

  // A real Back that went past the sentinel: peel the top overlay, or — if
  // nothing is open — consult the root exit guard.
  const top = stack[stack.length - 1];
  if (top) {
    top(); // close the top overlay, or step back one level inside it
    // Anything still open (or a step-back that kept this overlay mounted) →
    // re-arm. A just-closed overlay unregisters a tick later; the worst case is a
    // single harmless same-URL sentinel left behind.
    if (stack.length > 0) arm();
    else if (exitGuard) arm(); // fall through to guarding the root
  } else if (exitGuard) {
    if (exitGuard()) arm(); // first press: show the hint and keep guarding
    else performExit(); // confirmed: actually leave
  }
}

function arm() {
  // `sentinel` tracks only whether our popstate listener is attached.
  if (!sentinel) {
    sentinel = true;
    window.addEventListener("popstate", onPop);
  }
  // Whether to push is decided by the ACTUAL current entry, not the flag: a route
  // navigation can bury an earlier sentinel, so a sub-screen overlay still needs
  // its own sentinel at the top (otherwise Back would leave the screen instead of
  // closing the overlay). If we're already sitting on a sentinel, reuse it.
  if (onSentinelEntry()) return;
  window.history.pushState({ ...(window.history.state ?? {}), [TAG]: true }, "");
}

function performExit() {
  // We're sitting on the app's entry; one more Back leaves the site (or closes
  // the installed PWA). The listener is already off and we didn't re-arm, so this
  // final Back isn't intercepted. (On a desktop first-entry tab there's nothing
  // before us, so this is simply a no-op — harmless.)
  window.history.back();
}

function register(handler: Handler): () => void {
  stack.push(handler);
  arm();
  return () => {
    const i = stack.lastIndexOf(handler);
    if (i !== -1) stack.splice(i, 1);
  };
}

function registerExitGuard(guard: ExitGuard): () => void {
  exitGuard = guard;
  arm(); // keep a sentinel under the root so the first exit Back is caught
  return () => {
    if (exitGuard === guard) exitGuard = null;
  };
}

// `open` defaults to true for the common case where the overlay component is
// mounted only while open (mount == open). Components that stay mounted and
// toggle an overlay via state pass the boolean so registration follows it.
export function useBackClose(handler: Handler, open = true) {
  const stable = useCallbackRef(handler);
  useEffect(() => {
    if (!open) return;
    return register(stable);
  }, [open, stable]);
}

// Root-screen "press Back again to exit" guard. While mounted, the first Back at
// the app root (nothing else open) is swallowed and `prompting` flips true (show
// a hint); a second Back within `windowMs` lets the app actually exit. Returns
// whether the hint should currently be shown.
export function useExitConfirm(windowMs = 2000): boolean {
  const [prompting, setPrompting] = useState(false);
  useEffect(() => {
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reset = () => {
      pending = false;
      setPrompting(false);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const guard: ExitGuard = () => {
      if (pending) {
        reset();
        return false; // second press → allow exit
      }
      pending = true;
      setPrompting(true);
      timer = setTimeout(reset, windowMs);
      return true; // first press → stay, show the hint
    };
    const unregister = registerExitGuard(guard);
    return () => {
      unregister();
      if (timer) clearTimeout(timer);
    };
  }, [windowMs]);
  return prompting;
}
