// Client helper for zero-state attachment fetching: pull a message part's bytes
// through the relay (which reads it from IMAP using the browser-held creds) and
// turn it into a blob URL the UI can use for <img src> / download links. The UI
// wiring (rewrite messageDTO attachment + cid URLs to call this) is the next step.
"use client";

import { relayPost } from "./relay";

export interface FetchedAttachment {
  url: string; // object URL — caller should URL.revokeObjectURL when done
  filename: string;
  contentType: string;
}

/** Fetch one attachment via the relay and return a blob object URL, or null. */
export async function fetchAttachmentBlob(
  mailbox: string,
  uid: number,
  index: number,
): Promise<FetchedAttachment | null> {
  const resp = await relayPost("/api/sync/relay-attachment", { mailbox, uid, index });
  if (!resp?.ok || typeof resp.dataBase64 !== "string") return null;
  const bin = atob(resp.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: resp.contentType || "application/octet-stream" });
  return {
    url: URL.createObjectURL(blob),
    filename: resp.filename || "attachment",
    contentType: resp.contentType || "application/octet-stream",
  };
}
