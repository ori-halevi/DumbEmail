// Mailbox credentials, held on the device so the relay can use them per-request
// and the SERVER never keeps the app password at rest — the last piece of "the
// server holds nothing sensitive".
//
// Keyed BY EMAIL (a map), so several logged-in accounts can each keep their own
// credentials and the relay can pick the set matching the request's active
// account — a single shared slot would send the wrong password once you add a
// second mailbox.
//
// TWO BACKENDS, chosen by where the app is running:
//
//   browser  localStorage. Plaintext on the device matches the accepted threat
//            model (anyone with the unlocked device could already open the stock
//            mail app); the real residual risk is XSS exfiltration, mitigated
//            separately by a strict CSP.
//
//   Android  the Android Keystore, via the native shell. That reasoning stops
//            holding in an installed app: the WebView's storage is a plain file
//            in the app's data directory, and an IMAP App Password is a
//            long-lived key to the user's entire mailbox. There it is encrypted
//            with a key generated inside secure hardware that this code cannot
//            read and that cannot leave the device — see CredentialStore.java.
//
// The native store is asynchronous and the read path here is not, because every
// relay call reads it. So it is hydrated ONCE into memory and the synchronous
// API serves that; `credsReady()` is what callers await before the first read.
"use client";

import { isNativeShell } from "./shell";
import { hasNativeChannel, nativeRequest, nativeSend } from "./native-channel";

const KEY = "zeroStateCreds";

export interface StoredCreds {
  password?: string;
  imapHost?: string;
  imapPort?: number;
}

/** email(lowercased) → creds. */
type CredsMap = Record<string, StoredCreds>;

function parseMap(raw: unknown): CredsMap {
  if (!raw || typeof raw !== "object") return {};
  // Back-compat: an old single-object payload ({password,...}) with no email
  // keys is ignored (it can't be matched to an account) — a re-login reseeds it.
  if ("password" in raw && !Object.values(raw).every((v) => v && typeof v === "object")) {
    return {};
  }
  return raw as CredsMap;
}

// ---------------------------------------------------------------- web backend
function readLocal(): CredsMap {
  try {
    return parseMap(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return {};
  }
}

function writeLocal(map: CredsMap): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable — relay falls back to the server-stored creds */
  }
}

function clearLocal(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------- native backend
let nativeCache: CredsMap | null = null;
let hydration: Promise<void> | null = null;

async function hydrate(): Promise<void> {
  if (!hasNativeChannel()) {
    // The shell should be there, but if the channel is missing we must not leave
    // every relay call waiting forever — fall back to whatever localStorage has.
    nativeCache = readLocal();
    return;
  }
  const raw = await nativeRequest("creds:load", "creds:");
  let map = raw ? parseMap(safeParse(raw)) : {};

  // One-time migration: an install that signed in before the Keystore existed
  // still has its credentials in localStorage. Move them in rather than making
  // the user log in again, then remove the plaintext copy — leaving it behind
  // would defeat the point of the move.
  if (Object.keys(map).length === 0) {
    const legacy = readLocal();
    if (Object.keys(legacy).length > 0) {
      map = legacy;
      nativeSend("creds:save:" + JSON.stringify(map));
    }
  }
  clearLocal();
  nativeCache = map;
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * Resolve once the credential store is readable.
 *
 * Instant in a browser. In the Android build the first call reads the Keystore
 * through the native channel; every later one resolves immediately. Await this
 * before the first `getCredsMap()` of a session — `relay.ts` does.
 */
export function credsReady(): Promise<void> {
  if (!isNativeShell()) return Promise.resolve();
  if (!hydration) hydration = hydrate();
  return hydration;
}

// ----------------------------------------------------------------- public API
function readMap(): CredsMap {
  if (!isNativeShell()) return readLocal();
  // Null means credsReady() was never awaited. Returning {} degrades to "no
  // credentials", which the relay already handles by prompting for re-auth —
  // the alternative, a stale or wrong password, would look like a server fault.
  return nativeCache ?? {};
}

function writeMap(map: CredsMap): void {
  if (!isNativeShell()) {
    writeLocal(map);
    return;
  }
  nativeCache = map;
  nativeSend("creds:save:" + JSON.stringify(map));
}

/** Store (or replace) one account's credentials, keyed by its email. */
export function storeCreds(email: string, c: StoredCreds): void {
  const e = email.trim().toLowerCase();
  if (!e) return;
  const map = readMap();
  map[e] = c;
  writeMap(map);
}

/** The full email→creds map, sent to the relay so it can pick the active set. */
export function getCredsMap(): CredsMap {
  return readMap();
}

/** Forget one account's credentials (single-account logout). */
export function removeCreds(email: string): void {
  const e = email.trim().toLowerCase();
  if (!e) return;
  const map = readMap();
  if (e in map) {
    delete map[e];
    writeMap(map);
  }
}

/** Forget every account's credentials (full logout). */
export function clearCreds(): void {
  if (isNativeShell()) {
    nativeCache = {};
    // Drops the ciphertext AND the Keystore key, so the old file is
    // unreadable even if it were recovered.
    nativeSend("creds:clear");
  }
  // Always clear localStorage too: a migrated install may still have a copy if
  // hydration never ran this session.
  clearLocal();
}
