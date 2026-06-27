// Client-side (OPFS) cache for contact photos — the BROWSER half of the avatar
// privacy split. Personal photos (Gravatar/Libravatar, keyed by a full address)
// are never stored on the server; this is their ONLY persistent cache. Domain
// logos that the proxy falls through to are cached here too (under the address),
// purely as a local fast-path — the server already dedupes them by domain.
//
// All ops degrade to no-op / null on any OPFS failure, so a worker hiccup just
// sends the caller back to the network rather than breaking avatars.
"use client";

import { clientAll, clientUpsert } from "./db/client-db";
import { normalizeEmail } from "../utils";

interface AvatarRow {
  email: string;
  source: string;
  content_type: string | null;
  data: Uint8Array | null;
  fetched_at: number;
}

// Mirror the server TTLs (queries.ts) so client and server expire in lockstep.
const TTL_OK_MS = 30 * 24 * 60 * 60 * 1000; // a real photo: re-check monthly
const TTL_LOGO_MS = 7 * 24 * 60 * 60 * 1000; // brand logos: weekly
const TTL_NONE_MS = 7 * 24 * 60 * 60 * 1000; // definitive miss: re-probe weekly
const TTL_THROTTLED_MS = 10 * 60 * 1000; // transient/quota miss: retry in ~10 min

const LOGO_SOURCES = new Set(["bimi", "brandfetch", "favicon"]);

function ttlFor(source: string): number {
  if (source === "throttled") return TTL_THROTTLED_MS;
  if (source === "none") return TTL_NONE_MS;
  if (LOGO_SOURCES.has(source)) return TTL_LOGO_MS;
  return TTL_OK_MS;
}

/** A fresh cached lookup for `email`:
 *   • a Blob object-URL string — a cached photo (caller paints it),
 *   • "miss" — a fresh negative ("we recently looked, found nothing"),
 *   • null — nothing fresh cached (caller should resolve via the proxy).
 *  A 'throttled' row is treated as null so we retry soon. Object-URLs are created
 *  here; the caller owns them for the session (same lifetime as the old session map). */
export async function getClientAvatar(email: string): Promise<string | "miss" | null> {
  const key = normalizeEmail(email);
  try {
    const rows = await clientAll<AvatarRow>(
      `SELECT email, source, content_type, data, fetched_at FROM avatar_cache WHERE email = ?`,
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    if (Date.now() - row.fetched_at > ttlFor(row.source)) return null; // stale → re-resolve
    if (row.source === "throttled") return null;
    if (row.source === "none" || !row.data) return "miss";
    // Cast: OPFS returns a plain Uint8Array, but TS's BlobPart rejects the generic
    // Uint8Array<ArrayBufferLike> (could be SharedArrayBuffer). It never is here.
    const blob = new Blob([row.data as unknown as BlobPart], {
      type: row.content_type || "application/octet-stream",
    });
    return URL.createObjectURL(blob);
  } catch {
    return null; // OPFS unavailable → fall back to the network
  }
}

/** Persist a resolved photo (or a negative, `source='none'`/`'throttled'`, data
 *  null) keyed by the full address. Best-effort: swallows OPFS errors. */
export async function putClientAvatar(
  email: string,
  source: string,
  contentType: string | null,
  data: Uint8Array | null,
): Promise<void> {
  const key = normalizeEmail(email);
  try {
    await clientUpsert("avatar_cache", [
      {
        email: key,
        source,
        content_type: contentType,
        data,
        fetched_at: Date.now(),
      },
    ]);
  } catch {
    // best-effort: a failed cache write just means we re-resolve next time
  }
}
