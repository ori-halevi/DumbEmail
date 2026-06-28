import { Loader2 } from "lucide-react";

// Suspense fallback for the topic-list / contact segment. Forwarding usually
// targets a DIFFERENT contact, so this (the higher boundary inside the persisted
// chats layout) is what fires during the navigation — without it the source chat
// stays frozen for the whole force-dynamic round-trip. See [threadId]/loading.tsx.
export default function ContactLoading() {
  return (
    <div
      className="app-screen flex items-center justify-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <Loader2 className="h-7 w-7 animate-spin" style={{ color: "var(--muted)" }} />
    </div>
  );
}
