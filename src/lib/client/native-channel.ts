// The one pipe between the page and the Android shell.
//
// `DeNative` is injected by MainActivity with
// `WebViewCompat.addWebMessageListener`, bound to the app's own origin — so the
// sandboxed iframe that renders untrusted email HTML cannot see it, and nor can
// anything else in the WebView. That origin binding is why it is safe to carry
// secrets (the mailbox credentials) over it, and it is the reason the shell does
// NOT use `addJavascriptInterface`, which would expose the same object to every
// frame.
//
// Messages are plain strings with a `prefix:` convention. Replies come back as
// "message" events on the same object, so this module owns the single listener
// and fans out to whoever is waiting — rather than every feature attaching its
// own and filtering.
"use client";

type NativeChannel = {
  postMessage(data: string): void;
  addEventListener?(type: "message", fn: (e: MessageEvent<string>) => void): void;
  onmessage?: ((e: MessageEvent<string>) => void) | null;
};

function channel(): NativeChannel | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { DeNative?: NativeChannel }).DeNative ?? null;
}

/** Whether the shell is there to talk to. False in any browser. */
export function hasNativeChannel(): boolean {
  return channel() !== null;
}

const subscribers = new Set<(data: string) => void>();
let listening = false;

function listen(): void {
  if (listening) return;
  const ch = channel();
  if (!ch) return;
  listening = true;
  const onMessage = (e: MessageEvent<string>) => {
    const data = typeof e?.data === "string" ? e.data : "";
    // A copy: a subscriber may unsubscribe itself while being called (a
    // one-shot reply does exactly that), and mutating the live set mid-iteration
    // would skip the next one.
    for (const fn of [...subscribers]) {
      try {
        fn(data);
      } catch {
        /* one bad subscriber must not stop the others */
      }
    }
  };
  if (typeof ch.addEventListener === "function") ch.addEventListener("message", onMessage);
  else ch.onmessage = onMessage;
}

/** Fire and forget. Returns false when there is no shell. */
export function nativeSend(message: string): boolean {
  const ch = channel();
  if (!ch) return false;
  try {
    ch.postMessage(message);
    return true;
  } catch {
    return false;
  }
}

/** Subscribe to everything native sends; returns an unsubscribe. */
export function nativeOn(fn: (data: string) => void): () => void {
  listen();
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/**
 * Send a message and wait for the first reply carrying `replyPrefix`.
 *
 * Resolves to the text AFTER the prefix, or null when there is no shell or no
 * answer in time. It times out rather than hanging: a caller blocked forever on
 * a reply that never comes would wedge whatever it gates — here, every relay
 * call waiting on credentials.
 */
export function nativeRequest(
  message: string,
  replyPrefix: string,
  timeoutMs = 5000,
): Promise<string | null> {
  const ch = channel();
  if (!ch) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      off();
      clearTimeout(timer);
      resolve(value);
    };
    const off = nativeOn((data) => {
      if (data.startsWith(replyPrefix)) finish(data.slice(replyPrefix.length));
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
    if (!nativeSend(message)) finish(null);
  });
}
