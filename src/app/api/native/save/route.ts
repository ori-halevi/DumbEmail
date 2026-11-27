import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { getSessionAccount } from "@/lib/auth/session";
import { isNativeShell } from "@/lib/native";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A WebView cannot download. `<a download>` on a blob: URL — the way every
// attachment and the my-data export reach the disk on the web — does nothing at
// all in the app: no file, no error, no prompt. The button simply looks broken.
//
// Nothing in JavaScript can fix that; only Android can put a file where the
// person will find it, and only through MediaStore. But the bytes are in the
// page, and the bridge to Android is a Binder channel with a ~1 MB transaction
// limit — a base64'd attachment would blow it up.
//
// So the page POSTs the bytes HERE, to the server living inside the same app,
// which writes them to the app's cache directory. The page then hands Android
// nothing but the path, and Android copies it into Downloads. See saveFile() in
// [@/lib/client/save-file] for the page's half and MainActivity.saveToDownloads
// for Android's.
//
// The cache directory is the right staging ground: Android may reclaim it at any
// time, so a copy abandoned by a failure halfway through cannot accumulate.
export async function POST(req: Request) {
  // Loopback-only on a phone, but this is still an HTTP endpoint that writes
  // files, so it answers nobody who is not signed in — and does not exist at all
  // on the hosted server, where the browser can download by itself.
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

  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  if (!file) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  // A random DIRECTORY, and inside it the file under its own name. The random
  // part is what makes a filename out of a mail (`../../databases/dumbemail.db`)
  // harmless; the real name is what a viewer puts in its title bar, and a PDF
  // reader showing a UUID instead of the invoice's name is a worse answer than
  // it looks — it is the only name the person sees while reading it.
  // Path separators and control characters are the only characters that could
  // steer the write; everything else a mail names a file is kept verbatim.
  const safe = [...(file.name || "attachment")]
    .map((c) => (c < " " || c === "/" || c === "\\" ? "_" : c))
    .join("")
    .trim();
  const box = path.join(dir, "de-save", randomUUID());
  const staged = path.join(box, safe === "" || safe === "." || safe === ".." ? "attachment" : safe);
  try {
    await mkdir(box, { recursive: true });
    await sweep(path.join(dir, "de-save"), box);
    await writeFile(staged, Buffer.from(await file.arrayBuffer()));
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
  return NextResponse.json({ path: staged });
}

// A file on its way to Downloads is deleted once Android has copied it, but one
// opened in a viewer has to stay: the reader holds a URI permission and reads it
// when it pleases. Clear out yesterday's instead, so previewing files does not
// slowly fill the cache. (Android may reclaim the whole directory first; this is
// politeness, not a guarantee.)
const STALE_MS = 24 * 60 * 60 * 1000;

async function sweep(dir: string, keep: string): Promise<void> {
  try {
    const now = Date.now();
    for (const name of await readdir(dir)) {
      const p = path.join(dir, name);
      if (p === keep) continue;
      try {
        const info = await stat(p);
        if (now - info.mtimeMs > STALE_MS) await rm(p, { recursive: true, force: true });
      } catch {
        /* a file that vanished under us needs no cleaning */
      }
    }
  } catch {
    /* the sweep must never fail the save it runs before */
  }
}
