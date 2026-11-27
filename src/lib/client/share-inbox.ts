// Reads the payload the OS handed over when something was shared INTO
// DumbEmail. The /share screen calls `takePendingShare()` once on mount — it
// returns the shared files + text and clears the stash, so a refresh does not
// resurrect a stale share.
//
// The two shells carry it differently, because the OS hands it over
// differently: on the web a service worker catches the share_target POST and
// stashes it in IndexedDB (public/sw.js); in the APK the system delivers an
// intent to the Activity, which copies the files into the app's cache — a
// shared uri is readable only while that intent's grant lasts — and hands the
// page a manifest. The bytes then come back through the server inside the app,
// the same way every other file moves between the two halves.

import { hasNativeChannel, nativeRequest } from "./native-channel";

const SHARE_DB = "dumbemail-share";
const SHARE_STORE = "shares";
const SHARE_KEY = "pending";

export interface PendingShare {
  files: File[];
  title: string;
  text: string;
  url: string;
  ts: number;
}

function openShareDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(SHARE_DB, 1);
    // Mirror the SW's schema so a page load that races the SW still finds the store.
    open.onupgradeneeded = () => open.result.createObjectStore(SHARE_STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

/** Read and remove the pending shared payload. Null when there's nothing to share. */
export async function takePendingShare(): Promise<PendingShare | null> {
  if (hasNativeChannel()) return takeNativeShare();
  if (typeof indexedDB === "undefined") return null;
  let db: IDBDatabase;
  try {
    db = await openShareDb();
  } catch {
    return null;
  }
  try {
    const value = await new Promise<PendingShare | undefined>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      const store = tx.objectStore(SHARE_STORE);
      const get = store.get(SHARE_KEY);
      get.onsuccess = () => {
        store.delete(SHARE_KEY); // consume once
        resolve(get.result as PendingShare | undefined);
      };
      get.onerror = () => reject(get.error);
    });
    if (!value) return null;
    const files = (value.files ?? []).filter((f): f is File => f instanceof File);
    if (!files.length && !(value.text || value.url || value.title)) return null;
    return { ...value, files };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

interface NativeShare {
  text?: string;
  title?: string;
  files?: { path: string; name: string; type: string; size: number }[];
}

/** The APK's half: ask the shell what arrived, then fetch each staged file. */
async function takeNativeShare(): Promise<PendingShare | null> {
  const answer = await nativeRequest("share:pending", "share:", 8000);
  if (!answer) return null;
  let payload: NativeShare;
  try {
    payload = JSON.parse(answer) as NativeShare;
  } catch {
    return null;
  }
  const files: File[] = [];
  for (const meta of payload.files ?? []) {
    try {
      const res = await fetch("/api/native/shared-file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: meta.path }),
      });
      if (!res.ok) continue;
      const blob = await res.blob();
      files.push(new File([blob], meta.name || "shared", { type: meta.type || blob.type }));
    } catch {
      /* one file that will not come along is not worth losing the share for */
    }
  }
  // The staging copies have been read into memory; the cache does not need a
  // second copy of someone's photo sitting in it.
  void fetch("/api/native/shared-file", { method: "DELETE" }).catch(() => {});

  const text = payload.text ?? "";
  const title = payload.title ?? "";
  if (!files.length && !text && !title) return null;
  // A share is often a URL ALONE, in the text field — the web half keeps url
  // separate because the share_target form does; here there is one text, and
  // the screen treats both the same way.
  return { files, title, text, url: "", ts: Date.now() };
}
