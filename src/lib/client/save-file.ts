"use client";

import { hasNativeChannel, nativeRequest } from "./native-channel";

// Putting a file in front of the person — the two things a WebView will not do
// on its own: save one, and show one.
//
// On the web, `<a download>` and a new tab are the whole implementation. Inside
// the APK both are no-ops: WebView has no download manager, a blob: URL never
// even reaches a DownloadListener, and there is no second window to open. We
// proved it on the phone — the click fires, the anchor is happy, and nothing is
// written or shown anywhere.
//
// The native path is three hops, and all three are necessary:
//   1. take the bytes in the page (a Blob in hand, or fetched from our own API),
//   2. POST them to the server inside the app, which stages them on disk
//      (the bridge to Android is a ~1 MB Binder channel — the bytes cannot go
//      that way),
//   3. hand Android the path: MediaStore to keep it, or an ACTION_VIEW to show
//      it in whatever app on the phone reads that type.
//
// Both return false when nothing happened, so the caller can say so. Silence is
// what this used to do.
const SAVE_MS = 30_000;

/** Stage bytes on disk inside the app and return the path Android can read. */
async function stage(src: Blob | string, name: string): Promise<{ path: string; type: string } | null> {
  // A URL is fetched; bytes we already hold are used as they are. Note that this
  // WebView CANNOT fetch a blob: URL back — it fails outright — which is why
  // every caller that has the Blob passes the Blob.
  let blob: Blob;
  if (typeof src === "string") {
    const res = await fetch(src, { credentials: "same-origin" });
    if (!res.ok) return null;
    blob = await res.blob();
  } else {
    blob = src;
  }
  const form = new FormData();
  form.append("file", blob, name);
  const staged = await fetch("/api/native/save", { method: "POST", body: form });
  if (!staged.ok) return null;
  const { path } = (await staged.json()) as { path?: string };
  if (!path) return null;
  return { path, type: blob.type || "application/octet-stream" };
}

/** Keep the file: Downloads on Android, the browser's own download on the web. */
export async function saveFile(src: Blob | string, filename: string): Promise<boolean> {
  const name = (filename || "attachment").trim() || "attachment";

  if (!hasNativeChannel()) {
    // The web has had a working answer for this since 2010.
    const url = typeof src === "string" ? src : URL.createObjectURL(src);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (typeof src !== "string") setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  }

  try {
    const staged = await stage(src, name);
    if (!staged) return false;
    // A newline cannot occur in any of the three, and splitting on it keeps a
    // filename with every other character in it intact.
    const payload = [staged.path, name, staged.type].join("\n");
    return (await nativeRequest(`save:${payload}`, "save:", SAVE_MS)) === "ok";
  } catch {
    return false;
  }
}

/**
 * Show a file rather than keep it — the eye on an attachment.
 *
 * A WebView draws images and little else: a PDF, a document or a spreadsheet
 * would be an unreadable blob. Android already knows which app reads each type,
 * so previewing means handing the file over. In a browser the same intent is a
 * new tab, which is exactly how a browser previews a PDF.
 *
 * `mime` is the mail's own Content-Type; Android falls back to the extension.
 */
export async function openFile(
  src: Blob | string,
  filename: string,
  mime?: string,
): Promise<boolean> {
  const name = (filename || "attachment").trim() || "attachment";

  if (!hasNativeChannel()) {
    const url = typeof src === "string" ? src : URL.createObjectURL(src);
    const win = window.open(url, "_blank");
    // Longer than a save: the tab reads it while the person looks at it.
    if (typeof src !== "string") setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return !!win;
  }

  try {
    const staged = await stage(src, name);
    if (!staged) return false;
    const payload = [staged.path, name, mime || staged.type].join("\n");
    return (await nativeRequest(`view:${payload}`, "view:", SAVE_MS)) === "ok";
  } catch {
    return false;
  }
}
