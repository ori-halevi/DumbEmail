"use client";

import { hasNativeChannel, nativeRequest } from "./native-channel";

// Putting a file on the person's device — the one thing a WebView will not do.
//
// On the web, `<a download>` is the whole implementation. Inside the APK it is a
// no-op: WebView has no download manager of its own, and a blob: URL never even
// reaches a DownloadListener. We proved it on the phone — the click fires, the
// anchor is happy, and nothing is written anywhere. Every "save this attachment"
// in the app was silently dead.
//
// The native path is three hops, and all three are necessary:
//   1. fetch the bytes in the page (they are a blob: URL, or our own API),
//   2. POST them to the server inside the app, which stages them on disk
//      (the bridge to Android is a ~1 MB Binder channel — the bytes cannot go
//      that way),
//   3. hand Android the path, and let MediaStore put the file in Downloads.
//
// Returns false when the file did not land, so the caller can say so. Silence is
// what this used to do.
const SAVE_MS = 30_000;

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
    // A URL is fetched; bytes we already hold are used as they are. Note that
    // this WebView CANNOT fetch a blob: URL — it fails outright — which is why
    // every caller that has the Blob passes the Blob.
    let blob: Blob;
    if (typeof src === "string") {
      const res = await fetch(src, { credentials: "same-origin" });
      if (!res.ok) return false;
      blob = await res.blob();
    } else {
      blob = src;
    }

    const form = new FormData();
    form.append("file", blob, name);
    const staged = await fetch("/api/native/save", { method: "POST", body: form });
    if (!staged.ok) return false;
    const { path } = (await staged.json()) as { path?: string };
    if (!path) return false;

    // A newline cannot occur in any of the three, and splitting on it keeps a
    // filename with every other character in it intact.
    const payload = [path, name, blob.type || "application/octet-stream"].join("\n");
    return (await nativeRequest(`save:${payload}`, "save:", SAVE_MS)) === "ok";
  } catch {
    return false;
  }
}
