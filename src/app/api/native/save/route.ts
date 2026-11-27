import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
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

  // The staged name is ours alone — a random one, so a filename out of a mail
  // (`../../databases/dumbemail.db`) can never steer the write. The name the
  // person sees is chosen by Android from the one the page sends separately.
  const staged = path.join(dir, "de-save", randomUUID());
  try {
    await mkdir(path.dirname(staged), { recursive: true });
    await writeFile(staged, Buffer.from(await file.arrayBuffer()));
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
  return NextResponse.json({ path: staged });
}
