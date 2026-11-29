"use client";

// A tiny global toast store — the app-wide channel for surfacing errors (and the
// occasional success/info) so the user always understands what happened: a mistake
// they made (validation → a warning) or something abnormal (server/auth → an error).
// Mirrors connection.ts's external-store pattern. The <Toaster> renders the stack;
// any module can push via pushToast / toastError without a React context.

import { useSyncExternalStore } from "react";
import { ApiError } from "./errors";
import { clientT } from "./t";

// "progress" is the one non-terminal kind: a spinner bar for an action that runs in
// the BACKGROUND while the user keeps using the app (see toastPending).
export type ToastKind = "error" | "warning" | "success" | "info" | "progress";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  // An optional one-tap action (e.g. "re-login" on an auth error).
  action?: { label: string; run: () => void };
}

const EMPTY: Toast[] = [];
let toasts: Toast[] = EMPTY;
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const DEFAULT_TTL = 6000;

function emit(): void {
  for (const l of listeners) l();
}

function armTimer(id: number, ttl: number): void {
  const prev = timers.get(id);
  if (prev) clearTimeout(prev);
  if (ttl > 0) timers.set(id, setTimeout(() => dismissToast(id), ttl));
}

function addToast(t: Omit<Toast, "id">, ttl: number): number {
  const id = nextId++;
  toasts = [...toasts, { ...t, id }];
  emit();
  armTimer(id, ttl);
  return id;
}

/** Show a toast. A duplicate (same kind+message already up) just refreshes its
 *  timer, so a retried action can't stack five identical bars. */
export function pushToast(t: Omit<Toast, "id">, ttl: number = DEFAULT_TTL): number {
  const existing = toasts.find((x) => x.kind === t.kind && x.message === t.message);
  if (existing) {
    armTimer(existing.id, ttl);
    return existing.id;
  }
  return addToast(t, ttl);
}

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
  const next = toasts.filter((x) => x.id !== id);
  if (next.length !== toasts.length) {
    toasts = next.length ? next : EMPTY;
    emit();
  }
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts,
    () => EMPTY,
  );
}

// ── Suppression ─────────────────────────────────────────────────────────────
// Run an async op WITHOUT auto error-toasts — for calls the caller already handles
// itself (a background poll that silently retries, a send that shows a failed bubble
// + retry). Depth-counted so nesting is safe; the toast layer reads it synchronously
// inside the failed call, before the finally runs.
let suppressDepth = 0;
// Ops that opt OUT of silencing the non-error notices (the "still working, just
// slow" note) while still suppressing error toasts — see the `notices` option.
// Like suppressDepth this is global, so a background op running CONCURRENTLY with a
// foreground one can slip its slow note through. Harmless (the note is true either
// way) and not worth per-call plumbing.
let noticeDepth = 0;

export function suppressErrorToasts<T>(
  fn: () => Promise<T>,
  // Keep the non-error NOTICES (relay.ts's slow-call note) even inside the
  // suppression. For a FOREGROUND op the user is watching a spinner for — opening
  // a chat — silencing that note is what turns a slow relay call into an apparent
  // freeze: the screen sits on "טוען הודעות" with nothing to say it's still alive.
  // Errors stay suppressed (the caller shows them inline).
  opts: { notices?: boolean } = {},
): Promise<T> {
  suppressDepth++;
  if (opts.notices) noticeDepth++;
  return fn().finally(() => {
    suppressDepth--;
    if (opts.notices) noticeDepth--;
  });
}

/** Whether the non-error NOTICES are currently silenced (inside a
 *  suppressErrorToasts scope that didn't opt into `notices`). Lets feedback like
 *  relay.ts's "this is taking a while" note stay silent for background ops the
 *  caller already handles itself, while foreground ops keep it. */
export function toastsSuppressed(): boolean {
  return suppressDepth > 0 && noticeDepth === 0;
}

/** A green confirmation toast for a completed action ("נמחק", "נשמר"…). Short-lived. */
export function toastSuccess(message: string, ttl = 3000): number {
  return pushToast({ kind: "success", message }, ttl);
}

// ── Background progress ───────────────────────────────────────────────────────
// A destructive action (a delete) must never hold the user hostage in its modal
// while an IMAP round-trip runs: the dialog closes on confirm, the list updates
// optimistically, and THIS bar carries the "it's happening" signal — visible,
// non-blocking, and swapped in place for the outcome by resolveToast.

/** A sticky spinner toast for an op running in the background. Never auto-
 *  dismisses (only resolveToast / the ✕ ends it), and never dedupes — two
 *  concurrent deletes each own their bar, so resolving one can't hijack the other. */
export function toastPending(message: string): number {
  return addToast({ kind: "progress", message }, 0);
}

/** End a toastPending bar by swapping it in place for the outcome — same slot, so
 *  the bar doesn't jump. If the user already dismissed it, the outcome is pushed as
 *  a fresh toast instead: a failed delete has to be seen either way. Errors stay up
 *  until acknowledged (ttl 0), like toastError's. */
export function resolveToast(
  id: number,
  kind: ToastKind,
  message: string,
  ttl: number = kind === "error" ? 0 : 3000,
): number {
  const idx = toasts.findIndex((x) => x.id === id);
  if (idx === -1) return pushToast({ kind, message }, ttl);
  const next = toasts.slice();
  next[idx] = { id, kind, message };
  toasts = next;
  emit();
  armTimer(id, ttl);
  return id;
}

// ── Error → toast ─────────────────────────────────────────────────────────────

/** Turn any thrown value into a toast. Network errors are skipped (the
 *  ConnectionBanner already shows connectivity); validation (a user mistake) is a
 *  warning, everything else an error; an auth error offers a re-login tap. Returns
 *  the toast id, or null when nothing was shown (suppressed / network). */
export function toastError(err: unknown): number | null {
  if (suppressDepth > 0) return null;
  const cls = err instanceof ApiError ? err.clientClass : "unknown";
  if (cls === "network") return null; // the offline banner owns connectivity
  const t = clientT();
  const message = err instanceof Error && err.message ? err.message : t("toast.genericError");
  const kind: ToastKind = cls === "validation" ? "warning" : "error";
  const action =
    cls === "auth" && typeof window !== "undefined"
      ? { label: t("toast.reloginAction"), run: () => window.location.assign("/login") }
      : undefined;
  // An error is something abnormal the user must actually see — don't let it
  // evaporate while they're typing/reading. It stays until they tap ✕ (or an
  // action). A warning is a softer "your mistake" note, so it still auto-dismisses.
  const ttl = kind === "error" ? 0 : DEFAULT_TTL;
  return pushToast({ kind, message, action }, ttl);
}
