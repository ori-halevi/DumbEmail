// Back, as an event — the Android build's replacement for the browser's
// after-the-fact history guessing.
//
// In a browser you cannot intercept Back. By the time any code runs the
// navigation has already happened, so the only way to make a sheet close instead
// of the page leaving is to park throwaway history entries in advance and work
// out, afterwards, what the pop meant. That is what [./useBackClose] does, and
// every rule in it — dedicated sentinels per overlay, re-arming, a next-tick
// check for pushStates that mobile browsers silently drop, "never navigate from
// inside popstate" — exists because of that one constraint.
//
// Inside our own app the constraint is gone. MainActivity consumes the press and
// calls `window.__deBack()`; we decide what Back means and act. Nothing is
// speculative, so there is nothing to arm, nothing to re-arm, and nothing to
// clean up when a screen changes.
//
// The shape of the decision is deliberately the same as the web path's, so both
// share the hooks and the overlays know nothing about which one is running:
//   1. an open overlay or transient mode, topmost first
//   2. the root screen's "press Back again to exit" guard
//   3. otherwise, up the spine — history.back(), or ask Android to background us

/** Return "keep" to mean "I handled Back by stepping back one internal level and
 *  I am STILL open"; anything else means "I closed". Identical to the web path. */
type Handler = () => void | "keep";
type BottomAction = "stay" | "exit";
type BottomGuard = () => BottomAction;

import { nativeSend } from "./native-channel";

declare global {
  interface Window {
    __deBack?: () => void;
  }
}

const stack: Handler[] = [];
let bottomGuard: BottomGuard | null = null;
let bottomGuardInterrupted: (() => void) | null = null;
let installed = false;

/** Ask Android to background the task. Not an error if the channel is missing —
 *  the native side then falls back on its own (it treats an unhandled press as
 *  "background me"), so Back is never dead. */
function askNativeToExit(): void {
  // Not an error if the channel is missing: native treats an unhandled press as
  // "background me", so Back is never dead.
  nativeSend("exit");
}

// How many entries WE have pushed since the app's first page — i.e. how deep
// down the spine we are, and therefore whether a Back has anywhere to go.
//
// `history.length` cannot answer that, and the way it fails is quiet: it counts
// FORWARD entries too. Walk into a chat and back out and it stays 2 while the
// cursor sits at the oldest entry, so `history.back()` becomes a no-op and Back
// does nothing at all — the user is stuck with a dead button at the root. (The
// web path rejected the same heuristic for its own reasons; this is a second,
// independent one.)
//
// Counting our own pushes is exact. Forward navigation would corrupt it, but
// this app has no forward affordance and never calls `history.forward()`, so
// every popstate here is a Back.
let depth = 0;
let tracking = false;

function trackDepth(): void {
  if (tracking) return;
  tracking = true;
  const push = window.history.pushState.bind(window.history);
  window.history.pushState = function (...args: Parameters<History["pushState"]>) {
    depth += 1;
    return push(...args);
  };
  // replaceState deliberately left alone: it swaps the current entry rather
  // than adding one, so it must not change how deep we are.
  window.addEventListener("popstate", () => {
    if (depth > 0) depth -= 1;
  });
}

function canGoUpTheSpine(): boolean {
  return depth > 0;
}

/** The route one level up the spine, or null at a top-level screen.
 *
 *  Only needed when a screen was opened with nothing behind it — a cold deep
 *  link, or a notification tap straight into a chat. Without this, Back there
 *  would background the app instead of going up, which is the one behaviour the
 *  web path had to accept and this one does not. */
function parentRoute(): string | null {
  const parts = window.location.pathname.split("/").filter(Boolean);
  if (parts.length <= 1) return null; // "/chats", "/login" — already top level
  return "/" + parts.slice(0, -1).join("/");
}

function onBack(): void {
  const top = stack[stack.length - 1];
  if (top) {
    // A higher-priority Back is being handled, so the root's exit countdown
    // restarts: this press was never the first of a deliberate two-press exit.
    bottomGuardInterrupted?.();
    // A handler that THROWS is dropped, exactly like one that closed.
    //
    // Without this, the press was consumed, the overlay stayed open and the
    // broken handler stayed on top of the stack — so every further press
    // re-entered it and Back was dead for the rest of the session, for the
    // whole spine underneath it, with no way back short of force-stopping the
    // app. A handler that cannot answer has forfeited its turn; the press
    // belongs to whatever is under it.
    let keep = false;
    try {
      keep = top() === "keep";
    } catch {
      keep = false;
    }
    if (!keep) {
      // Closed. Drop it now; its unmount will try to splice again, harmlessly.
      const i = stack.lastIndexOf(top);
      if (i !== -1) stack.splice(i, 1);
    }
    return;
  }

  if (bottomGuard) {
    if (bottomGuard() === "exit") askNativeToExit();
    return;
  }

  // Nothing of ours is open: this is ordinary up-the-spine navigation. Calling
  // history.back() here is safe in a way it never was on the web path, because
  // we are NOT inside a popstate handler — this is a plain native event.
  if (canGoUpTheSpine()) {
    window.history.back();
    return;
  }
  // Nothing behind us. Either we are at a top-level screen — Back there
  // backgrounds the app, as it does in any Android app — or this screen was
  // opened cold, and Back should still climb the hierarchy rather than quit.
  const parent = parentRoute();
  if (parent) window.location.assign(parent);
  else askNativeToExit();
}

/** Idempotent; safe to call from any screen's mount.
 *
 *  Install EAGERLY (see `NativeBackInstaller`) rather than only when something
 *  registers. Until `window.__deBack` exists MainActivity has no page handler
 *  to call and falls back to backgrounding the app — which is right at the root
 *  and wrong everywhere else, so a screen that happens to register nothing
 *  would quietly drop the user out of the app on Back. */
export function installNativeBack(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  trackDepth();
  window.__deBack = onBack;
}

const install = installNativeBack;

export function nativeRegister(handler: Handler): () => void {
  install();
  stack.push(handler);
  return () => {
    const i = stack.lastIndexOf(handler);
    if (i !== -1) stack.splice(i, 1);
  };
}

export function nativeRegisterBottomGuard(
  guard: BottomGuard,
  onInterrupted?: () => void,
): () => void {
  install();
  bottomGuard = guard;
  bottomGuardInterrupted = onInterrupted ?? null;
  return () => {
    if (bottomGuard === guard) {
      bottomGuard = null;
      bottomGuardInterrupted = null;
    }
  };
}

/** The web path needs this to drop a stale popstate listener a previous screen
 *  left armed. Nothing is armed here, so it only clears a guard that outlived
 *  its screen — kept so both paths expose the same surface. */
export function nativeResetForScreen(): void {
  install();
  bottomGuard = null;
  bottomGuardInterrupted = null;
}

/** Test seam, mirroring `__backTest` on the web path. */
export const __nativeBackTest = {
  register: nativeRegister,
  registerBottomGuard: nativeRegisterBottomGuard,
  resetForScreen: nativeResetForScreen,
  stackLen: () => stack.length,
  fireBack: () => onBack(),
  depth: () => depth,
  reset: () => {
    stack.length = 0;
    bottomGuard = null;
    bottomGuardInterrupted = null;
    depth = 0;
  },
};
