// The preferences cookie: the only copy of the user's settings the SERVER can
// read, and therefore the one that decides whether the first paint is right.
//
// It carries BOTH halves of the split (see DEVICE_PREF_KEYS):
//
//   * the device half is its real home — this cookie plus a localStorage mirror,
//     and nowhere else;
//   * the account half is only a cache of the mailbox that is signed in now, so
//     that a signature or a composer default is there before the database answers.
//
// Replacing the account half when the active mailbox changes is the SERVER's
// job, not this module's: /api/auth/switch answers with a Set-Cookie, so
// anything the client wrote first would simply be overwritten. See
// prefsForAccountSwitch.
"use client";

import {
  PREFS_COOKIE,
  deviceScoped,
  parseRawPrefsCookie,
  serializePrefsCookie,
  type Prefs,
} from "@/lib/prefs/prefs";

const ONE_YEAR = 60 * 60 * 24 * 365;

export function writePrefsCookie(prefs: Partial<Prefs>): void {
  try {
    const v = serializePrefsCookie(prefs);
    document.cookie = `${PREFS_COOKIE}=${v};path=/;max-age=${ONE_YEAR};samesite=lax`;
  } catch {
    /* cookies disabled — prefs still live in state, localStorage and the DB */
  }
}
