import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getFreshAvatar, putAvatar } from "@/lib/db/queries";
import { resolveAvatar } from "@/lib/avatar/resolve";
import { normalizeEmail } from "@/lib/utils";
import type { AvatarCacheRow } from "@/lib/db/types";

export const runtime = "nodejs";

// Proxy + cache for contact photos. The <Avatar> component points an <img> here;
// we resolve the photo server-side (Gravatar/BIMI/favicon — see resolveAvatar),
// cache the bytes (and negatives) in SQLite, and serve them same-origin. A 404
// means "no photo" and the component falls back to its initials circle.

// Dedupe concurrent first-time resolves of the same address within this process,
// so ten contact rows mounting at once trigger one network probe, not ten.
const inFlight = new Map<string, Promise<AvatarCacheRow | null>>();

function resolveAndCache(email: string): Promise<AvatarCacheRow | null> {
  const existing = inFlight.get(email);
  if (existing) return existing;
  const job = (async () => {
    const { avatar, transient } = await resolveAvatar(email);
    // No photo + a transient failure (quota/5xx/network) → cache as 'throttled'
    // (short TTL) so we retry in minutes instead of poisoning a negative for a
    // week. A clean miss caches as 'none'; a hit caches its real source.
    const source = avatar?.source ?? (transient ? "throttled" : "none");
    putAvatar(email, source, avatar?.contentType ?? null, avatar?.data ?? null);
    return getFreshAvatar(email) ?? null;
  })().finally(() => inFlight.delete(email));
  inFlight.set(email, job);
  return job;
}

// Changes whenever the photo is re-resolved (fetched_at) or swapped (source/size),
// so a refreshed logo busts the browser cache while unchanged ones get a cheap 304.
function avatarETag(row: AvatarCacheRow): string {
  const len = row.data ? (row.data as Buffer).length : 0;
  return `"${row.source}-${row.fetched_at}-${len}"`;
}

function serve(row: AvatarCacheRow, req: Request): Response {
  const etag = avatarETag(row);
  // Revalidate often (short max-age + must-revalidate) so a re-resolved logo is
  // never stuck behind a day-long cache; the ETag makes the recheck a tiny 304.
  const cacheControl = "private, max-age=300, must-revalidate";
  if (req.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": cacheControl } });
  }
  const body = new Uint8Array(row.data as Buffer);
  return new Response(body, {
    headers: {
      "Content-Type": row.content_type || "application/octet-stream",
      "Content-Length": String(body.byteLength),
      "Cache-Control": cacheControl,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "X-Avatar-Source": row.source,
      // Defense-in-depth for BIMI SVGs: if this URL is ever opened top-level,
      // forbid scripts so a hostile logo can't run in our origin.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

const notFound = () =>
  new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, max-age=600" } });

export async function GET(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const email = normalizeEmail(new URL(req.url).searchParams.get("email"));
  if (!email || !email.includes("@")) return notFound();

  const cached = getFreshAvatar(email);
  if (cached) return cached.source !== "none" && cached.data ? serve(cached, req) : notFound();

  const resolved = await resolveAndCache(email);
  return resolved && resolved.source !== "none" && resolved.data ? serve(resolved, req) : notFound();
}
