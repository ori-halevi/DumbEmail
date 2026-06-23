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
    const found = await resolveAvatar(email);
    putAvatar(email, found?.source ?? "none", found?.contentType ?? null, found?.data ?? null);
    return getFreshAvatar(email) ?? null;
  })().finally(() => inFlight.delete(email));
  inFlight.set(email, job);
  return job;
}

function serve(row: AvatarCacheRow): Response {
  const body = new Uint8Array(row.data as Buffer);
  return new Response(body, {
    headers: {
      "Content-Type": row.content_type || "application/octet-stream",
      "Content-Length": String(body.byteLength),
      // Stable per address; let the (private — it's behind auth) browser cache
      // keep it a day so re-renders never re-hit us.
      "Cache-Control": "private, max-age=86400",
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
  if (cached) return cached.source !== "none" && cached.data ? serve(cached) : notFound();

  const resolved = await resolveAndCache(email);
  return resolved && resolved.source !== "none" && resolved.data ? serve(resolved) : notFound();
}
