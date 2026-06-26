// The client's record of which logged-in mailbox is ACTIVE on the server session.
//
// In zero-state the browser's OPFS store can hold the data of SEVERAL accounts at
// once (fast Telegram-style switching keeps each one's mail cached). But every
// local read has to be scoped to ONE account, and that account MUST be the one the
// server session is authenticated as — otherwise the relay (authed as the active
// account) gets handed another mailbox's rows, and reads resolve to the wrong
// account ("thread not found in local store"). The old code guessed the account by
// "most recently synced", which is correct only with a single account and silently
// wrong as soon as a second mailbox is added.
//
// This module is the single source of truth for that choice. We key by EMAIL, not
// by the OPFS account id: email is the stable cross-session identity (accounts are
// UNIQUE(email), and the relay deliberately guards against server-side id changes),
// it's available in every auth response (login / switch / logout / sync delta), and
// currentAccountId() resolves it to the local id at read time.
//
// Plaintext email in localStorage matches the accepted zero-state threat model
// (the creds map already lives there). Shared across tabs by design: a switch in
// one tab rewrites the shared session cookie AND this key together, so other tabs
// resolve to the same active mailbox the relay will authenticate as.
"use client";

const KEY = "zeroStateActiveEmail";

/** The active mailbox's email (lowercased), or null when none is recorded yet
 *  (a legacy store from before this feature, or after a full logout). */
export function getActiveAccountEmail(): string | null {
  try {
    return window.localStorage.getItem(KEY) || null;
  } catch {
    return null;
  }
}

/** Record (or, with null, clear) the active mailbox. Called from every place that
 *  changes which account the server session is authenticated as: login, switch,
 *  logout, "forget", and — as the authoritative self-heal — after each sync, whose
 *  relay delta carries the truly-active account. Lowercased so it matches the
 *  accounts table and the email-keyed creds map. */
export function setActiveAccountEmail(email: string | null | undefined): void {
  try {
    const e = email?.trim().toLowerCase();
    if (e) window.localStorage.setItem(KEY, e);
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable — currentAccountId() falls back to the sync heuristic */
  }
}

/** Install a cross-tab watcher. The session cookie is shared across tabs, so when
 *  one tab switches/adds/removes the active mailbox, every OTHER open tab is now
 *  authenticated as that account too — but still showing the previous one's cached
 *  rows over the now-switched data source. The `storage` event fires only in those
 *  other tabs (never the one that made the change) and only on a real value change,
 *  so this can't loop. `onChange` should reload to re-anchor the UI. Returns an
 *  unsubscribe fn. No-op during SSR. */
export function watchActiveAccount(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: StorageEvent) => {
    if (e.key === KEY && e.oldValue !== e.newValue) onChange();
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}
