import { Loader2 } from "lucide-react";

// Instant Suspense fallback for the conversation route. Without it, navigating
// INTO a chat (e.g. landing a staged forward) leaves the PREVIOUS chat frozen on
// screen for the whole force-dynamic server round-trip — up to several seconds —
// because React holds the old tree until the new one is ready. A themed, near-
// empty canvas makes the swap feel immediate; the real chat paints over it.
export default function ChatLoading() {
  return (
    <div
      className="app-screen chat-wallpaper relative mx-auto flex w-full max-w-2xl flex-col items-center justify-center"
      style={{ backgroundColor: "var(--chat-bg)" }}
    >
      <Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--accent)" }} />
    </div>
  );
}
