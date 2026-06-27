import { NextResponse } from "next/server";
import { getSessionAccount } from "@/lib/auth/session";
import { getFreshAvatar, putAvatar } from "@/lib/db/queries";
import {
  resolvePersonalAvatar,
  resolveDomainAvatar,
  avatarDomain,
  hasDomainAvatar,
} from "@/lib/avatar/resolve";
import { normalizeEmail } from "@/lib/utils";
import type { AvatarCacheRow } from "@/lib/db/types";
import type { ResolveOutcome } from "@/lib/avatar/resolve";

export const runtime = "nodejs";

// Proxy + cache for contact photos. The <Avatar> component points a fetch() here;
// we resolve the photo server-side (Gravatar/BIMI/favicon — see resolveAvatar)
// and serve the bytes same-origin. A 404 means "no photo" and the component falls
// back to its initials circle.
//
// PRIVACY SPLIT (the whole point of this endpoint's shape):
//   • PERSONAL photos (Gravatar/Libravatar, keyed by a full address) are resolved
//     ephemerally and NEVER written to the server — the server must hold no list
//     of who anyone talks to. Fetching still happens here (so the user's browser
//     never contacts Gravatar — no IP / "email opened" leak), but the ONLY cache
//     for a personal photo is the browser's own OPFS store (see Avatar.tsx).
//   • DOMAIN logos (BIMI/Brandfetch/favicon) are PUBLIC brand assets, identical
//     for every user of that domain, so they're cached server-side keyed by
//     `@domain` and deduped instance-wide. No address is ever the key.
// putAvatar enforces this: it rejects any key that isn't an `@domain`.

// Dedupe concurrent first-time resolves of the same target within this process,
// so ten contact rows mounting at once trigger one network probe, not ten. Keyed
// by the address (personal) or `@domain` (domain) — the same string we resolve.
const inFlight = new Map<string, Promise<ResolveOutcome>>();

function once(key: string, run: () => Promise<ResolveOutcome>): Promise<ResolveOutcome> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const job = run().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

// Build a servable row from a freshly-resolved personal photo, WITHOUT persisting
// it (the server keeps nothing address-keyed). fetched_at is "now" so the ETag is
// stable for this response; the browser/OPFS owns any real caching.
function ephemeralRow(source: string, outcome: ResolveOutcome): AvatarCacheRow {
  return {
    email: "", // never stored — this row only exists to drive serve()
    source,
    content_type: outcome.avatar?.contentType ?? null,
    data: outcome.avatar?.data ?? null,
    fetched_at: Date.now(),
  };
}

// Resolve + cache a DOMAIN logo, keyed by `@domain`. The one thing we persist.
async function resolveDomainCached(domain: string): Promise<AvatarCacheRow | null> {
  const key = `@${domain}`;
  const outcome = await once(key, () => resolveDomainAvatar(domain));
  // A transient failure (quota/5xx/network) → 'throttled' (short TTL) so we retry
  // in minutes instead of poisoning a week-long negative. A clean miss → 'none'.
  const source = outcome.avatar?.source ?? (outcome.transient ? "throttled" : "none");
  putAvatar(key, source, outcome.avatar?.contentType ?? null, outcome.avatar?.data ?? null);
  return getFreshAvatar(key) ?? null;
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

function servable(row: AvatarCacheRow | null, req: Request): Response {
  return row && row.source !== "none" && row.source !== "throttled" && row.data
    ? serve(row, req)
    : notFound();
}

export async function GET(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const email = normalizeEmail(new URL(req.url).searchParams.get("email"));
  if (!email || !email.includes("@")) return notFound();

  // Phase 1 — PERSONAL. Resolved ephemerally, never persisted server-side. The
  // browser (OPFS) is the only cache for a personal photo, so a repeat that
  // reaches here means the browser had no cached hit — resolve fresh and serve.
  const personal = await once(email, () => resolvePersonalAvatar(email));
  if (personal.avatar) return serve(ephemeralRow(personal.avatar.source, personal), req);

  // Phase 2 — DOMAIN. Only when the address has a brandable domain (not a shared
  // webmail host). This is the public, server-cached, deduped tier.
  const domain = avatarDomain(email);
  if (!hasDomainAvatar(domain)) return notFound(); // personal miss is final

  const cached = getFreshAvatar(`@${domain}`);
  if (cached) return servable(cached, req);
  return servable(await resolveDomainCached(domain), req);
}
