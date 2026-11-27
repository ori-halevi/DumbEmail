import { NextResponse } from "next/server";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { getSessionAccount } from "@/lib/auth/session";
import { isNativeShell } from "@/lib/native";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The bytes of a file the OS shared INTO the app.
//
// Android copied it out of the sharing app (whose permission grant expires with
// the intent) into our cache, and handed the page a path. A page cannot read a
// path — so it asks here, from the server living inside the same app, exactly
// as it POSTs bytes the other way when saving a file.
//
// The page is given a path it did not choose, but a path is a path: anything
// outside the share staging directory is refused, so a crafted request cannot
// turn this into "read any file the app can read".
export async function POST(req: Request) {
  if (!isNativeShell()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const account = await getSessionAccount();
  if (!account) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const dir = process.env.NATIVE_CACHE_DIR;
  if (!dir) {
    return NextResponse.json({ error: "no staging directory" }, { status: 500 });
  }

  let wanted: string | undefined;
  try {
    wanted = ((await req.json()) as { path?: string }).path;
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  if (!wanted) return NextResponse.json({ error: "bad request" }, { status: 400 });

  // resolve() first: `..` segments are collapsed before the prefix is checked,
  // which is the whole point of checking it.
  const root = path.resolve(dir, "de-share");
  const file = path.resolve(wanted);
  if (file !== root && !file.startsWith(root + path.sep)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  try {
    const bytes = await readFile(file);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(bytes.length),
        // It is a copy in a cache; nothing should keep a second one.
        "cache-control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}

// Clearing the staging directory once the page has what it needs. A share the
// person abandoned would otherwise sit in the cache until Android reclaims it.
export async function DELETE() {
  if (!isNativeShell()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const account = await getSessionAccount();
  if (!account) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const dir = process.env.NATIVE_CACHE_DIR;
  if (dir) {
    await rm(path.resolve(dir, "de-share"), { recursive: true, force: true }).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
