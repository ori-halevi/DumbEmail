// Reads the payload that the service worker stashed when the OS shared files/text
// into DumbEmail (see public/sw.js `handleShareTarget`). The /share screen calls
// `takePendingShare()` once on mount — it returns the shared files + text and
// clears the stash so a refresh doesn't resurrect a stale share.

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
