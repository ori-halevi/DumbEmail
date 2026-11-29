"use client";

// A tiny global store for "this device is missing the active account's mailbox
// credentials". The relay (relay.ts) raises it when an AUTH_REQUIRED error comes
// back — instead of a dead-end "log out and log back in" toast (which tempts a FULL
// logout that wipes the OTHER accounts' creds too), the app prompts to re-enter the
// password for JUST that one account and re-stores it locally.
//
// External-store pattern, mirroring connection.ts / toast.ts, so any module can
// raise it without a React context and a single <ReAuthSheet> renders the prompt.
//
// IT IS ALSO AWAITABLE, and that is the point. The sheet used to finish with
// `window.location.reload()` — the only way it had to re-fire the request that
// failed. That threw away the whole screen to recover one call: in the app (no
// tab, no refresh button) it reads as a crash, and anything the person had in
// flight went with it. Now the request waits here for its own answer and retries
// itself, so re-authenticating is invisible apart from the sheet.

import { useSyncExternalStore } from "react";

// The email of the account awaiting re-auth, or null when nothing is pending.
let pending: string | null = null;
// Everyone waiting on the current prompt. A burst of relay calls all failing the
// same way share ONE prompt and are all released by its single answer.
let waiters: ((ok: boolean) => void)[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/**
 * Ask the UI to prompt for THIS account's password (its creds are missing on this
 * device), and resolve once the person has answered: `true` when the password was
 * re-stored and the caller should retry, `false` when they gave up.
 *
 * De-duped. While a prompt is up, every further request joins it rather than
 * queueing a second one — including one naming a different mailbox, because there
 * is only ever one active mailbox and one sheet, and a second prompt behind the
 * first would just strand its waiters.
 */
export function requestReauth(email: string): Promise<boolean> {
  const e = email.trim().toLowerCase();
  if (!e) return Promise.resolve(false);
  const p = new Promise<boolean>((resolve) => waiters.push(resolve));
  if (pending === null) {
    pending = e; // lowercased to match the email-keyed creds map
    emit();
  }
  return p;
}

/**
 * Settle the prompt. `ok` is true only when the credentials are actually stored
 * again — every waiter uses it to decide whether retrying is worth anything.
 */
export function resolveReauth(ok: boolean): void {
  const release = waiters;
  waiters = [];
  const was = pending;
  pending = null;
  if (was !== null) emit();
  for (const r of release) r(ok);
}

/** Dismiss the prompt without new credentials (the user closed it). */
export function clearReauth(): void {
  resolveReauth(false);
}

/** The email awaiting re-auth, or null. Drives <ReAuthSheet>'s visibility. */
export function useReauthEmail(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => pending,
    () => null,
  );
}
