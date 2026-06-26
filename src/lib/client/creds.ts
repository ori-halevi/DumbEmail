// Browser-held mailbox credentials for zero-state mode. Stored in localStorage so
// the relay can use them per-request and the SERVER never needs to keep the app
// password at rest — the last piece of "the server holds nothing sensitive".
//
// Keyed BY EMAIL (a map), so several logged-in accounts can each keep their own
// credentials and the relay can pick the set matching the request's active
// account — a single shared slot would send the wrong password once you add a
// second mailbox.
//
// Plaintext on the device matches the accepted threat model (anyone with the
// unlocked device already has the native mail app); the real residual risk is
// XSS exfiltration, mitigated separately by a strict CSP. Cleared on logout.
"use client";

const KEY = "zeroStateCreds";

export interface StoredCreds {
  password?: string;
  imapHost?: string;
  imapPort?: number;
}

/** email(lowercased) → creds. */
type CredsMap = Record<string, StoredCreds>;

function readMap(): CredsMap {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!raw || typeof raw !== "object") return {};
    // Back-compat: an old single-object payload ({password,...}) with no email
    // keys is ignored (it can't be matched to an account) — a re-login reseeds it.
    if ("password" in raw && !Object.values(raw).every((v) => v && typeof v === "object")) {
      return {};
    }
    return raw as CredsMap;
  } catch {
    return {};
  }
}

function writeMap(map: CredsMap): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable — relay falls back to the server-stored creds */
  }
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
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
