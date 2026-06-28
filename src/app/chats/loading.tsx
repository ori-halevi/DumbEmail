import { Loader2 } from "lucide-react";

// Suspense fallback for the chats LIST. It lives inside the persisted chats layout,
// so the root app/loading.tsx can't cover it — without this, navigating back to the
// list from a deep route freezes the old screen for the force-dynamic round-trip.
export default function ChatsListLoading() {
  return (
    <div
      className="app-screen flex items-center justify-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <Loader2 className="h-7 w-7 animate-spin" style={{ color: "var(--muted)" }} />
    </div>
  );
}
