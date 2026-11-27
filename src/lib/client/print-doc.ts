"use client";

import { hasNativeChannel, nativeRequest } from "./native-channel";

// Turning a mail into a PDF.
//
// Almost nobody knows what a .eml file is; everybody knows a PDF. But neither
// shell can make one on its own: a WebView has no print support at all (unlike
// Chrome, `window.print()` does nothing there), and we are not about to ship a
// PDF writer and a layout engine to re-draw someone else's email ourselves.
//
// Android can, though — PrintManager renders a WebView to a real, vector,
// selectable-text PDF through the system's own "Save as PDF" printer. So the
// page hands Android the finished document and Android prints it:
//
//   page -> /api/native/save (the document, staged as a file on disk)
//        -> the bridge carries the PATH
//        -> an offscreen WebView loads it, PrintManager takes it from there.
//
// In a browser the same intent is window.print() on a hidden iframe, where
// "Save as PDF" is the user's own print dialog.
const PRINT_MS = 30_000;

/**
 * Blob URLs are per-document: the inline images of a mail are blobs belonging
 * to OUR page, and in the separate WebView that prints the file they would be
 * dead links. Inline them as data: URIs first, so the staged document stands on
 * its own — which is also what makes the PDF complete.
 */
async function selfContained(doc: string): Promise<string> {
  const urls = [...new Set(doc.match(/blob:[^"')\s]+/g) ?? [])];
  if (urls.length === 0) return doc;
  let out = doc;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const blob = await res.blob();
      const data: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      out = out.split(url).join(data);
    } catch {
      /* one image that will not come along is not worth failing the print for */
    }
  }
  return out;
}

/** @returns false when nothing was handed to a printer, so the caller can say so. */
export async function printHtml(doc: string, name: string): Promise<boolean> {
  const title = (name || "message").trim() || "message";
  const standalone = await selfContained(doc);

  if (!hasNativeChannel()) {
    // A hidden iframe rather than the page itself: printing `window` would
    // print the app around the mail.
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
    document.body.appendChild(frame);
    frame.srcdoc = standalone;
    // Bounded: a load event that never arrives would otherwise leave the caller
    // waiting forever on a frame nobody can see.
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      frame.addEventListener("load", done, { once: true });
      setTimeout(done, 10_000);
    });
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      frame.remove();
      return false;
    }
    // Left in place briefly: removing it during the print dialog cancels the job.
    setTimeout(() => frame.remove(), 60_000);
    return true;
  }

  try {
    const form = new FormData();
    form.append("file", new Blob([standalone], { type: "text/html" }), `${title}.html`);
    const staged = await fetch("/api/native/save", { method: "POST", body: form });
    if (!staged.ok) return false;
    const { path } = (await staged.json()) as { path?: string };
    if (!path) return false;
    return (await nativeRequest(`print:${path}\n${title}`, "print:", PRINT_MS)) === "ok";
  } catch {
    return false;
  }
}
