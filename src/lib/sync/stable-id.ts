// The ONE definition of the relay's deterministic re-keying id (server side).
//
// The sync engine mints RANDOM uuids per :memory: session, so the same entity would
// get a different id every sync — breaking cross-session identity on the client (and,
// with FK ON, causing conflicts/cascade wipes). Every relay route re-keys its rows to
// a DETERMINISTIC id derived from the row's stable natural key (contact↔email,
// thread↔thread_key, message↔Message-ID|mailbox:UID) so a given entity always carries
// the same id everywhere. This was copy-pasted into five relay routes; centralizing it
// removes the risk that one copy drifts (a different hash, or a different length) and
// silently stops `ON CONFLICT(id) DO UPDATE` from merging rows.
//
// MUST stay byte-for-byte compatible with the browser's async copy in
// src/lib/client/local-first.ts (it re-keys locally-created rows to the same id sync
// would assign). The client can't import this module — it runs node:crypto — so the
// two impls are kept in lockstep by a shared test vector in scripts/zerostate-selftest.ts.
import crypto from "node:crypto";

// 32 hex chars (128 bits) of the SHA-1 digest. Truncated to keep ids compact; the
// 2^64 birthday bound over the (accountId, type, naturalKey) space is far beyond any
// real mailbox. Changing this length is a breaking migration — every stored id rekeys.
export const STABLE_ID_LEN = 32;

export function stableId(...parts: (string | number | null | undefined)[]): string {
  return crypto
    .createHash("sha1")
    .update(parts.map((p) => String(p ?? "")).join("\x00"))
    .digest("hex")
    .slice(0, STABLE_ID_LEN);
}
