import { NextResponse } from "next/server";
import { readdir, readFile, rm } from "node:fs/promises";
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

// Clearing the staging copies once the page has read them. Named one by one,
// not as a directory: a second share can arrive while the first is still being
// read, and wiping the whole staging root would delete ITS bytes — which the
// page would then fail to fetch, and bounce to the chat list with nothing.
export async function DELETE(req: Request) {
  if (!isNativeShell()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const account = await getSessionAccount();
  if (!account) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }
  const dir = process.env.NATIVE_CACHE_DIR;
  if (!dir) return NextResponse.json({ ok: true });

  let paths: string[] = [];
  try {
    const body = (await req.json()) as { paths?: string[] };
    if (Array.isArray(body.paths)) paths = body.paths.filter((p) => typeof p === "string");
  } catch {
    /* no list, nothing to clear */
  }
  const root = path.resolve(dir, "de-share");
  for (const wanted of paths.slice(0, 64)) {
    const file = path.resolve(wanted);
    if (!file.startsWith(root + path.sep)) continue;
    await rm(file, { force: true }).catch(() => {});
    // And the per-share directory, once nothing is left in it. `rm` refuses a
    // directory without `recursive`, which is exactly the guard wanted here:
    // emptiness is checked first, so a share still being read keeps its own.
    const box = path.dirname(file);
    try {
      if ((await readdir(box)).length === 0) await rm(box, { recursive: true, force: true });
    } catch {
      /* already gone, or not ours to clear */
    }
  }
  return NextResponse.json({ ok: true });
}
