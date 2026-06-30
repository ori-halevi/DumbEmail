"use client";

// A tiny global store for "this browser is missing the active account's mailbox
// credentials". The relay (relay.ts) raises it when an AUTH_REQUIRED error comes
// back — instead of a dead-end "log out and log back in" toast (which tempts a FULL
// logout that wipes the OTHER accounts' creds too), the app prompts to re-enter the
// password for JUST that one account and re-stores it locally.
//
// External-store pattern, mirroring connection.ts / toast.ts, so any module can
// raise it without a React context and a single <ReAuthSheet> renders the prompt.

import { useSyncExternalStore } from "react";

// The email of the account awaiting re-auth, or null when nothing is pending.
let pending: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Ask the UI to prompt for THIS account's password (its creds are missing in this
 *  browser). De-duped: a burst of relay calls all failing the same way raises it
 *  once. Lowercased to match the email-keyed creds map. */
export function requestReauth(email: string): void {
  const e = email.trim().toLowerCase();
  if (!e || pending === e) return;
  pending = e;
  emit();
}

/** Dismiss the prompt (re-auth succeeded, or the user closed it). */
export function clearReauth(): void {
  if (pending === null) return;
  pending = null;
  emit();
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
