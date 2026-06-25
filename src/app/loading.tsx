import { Loader2 } from "lucide-react";

// Route-level loading state for the dynamic pages — a themed spinner instead of
// a blank document while a force-dynamic server component resolves its session.
export default function Loading() {
  return (
    <div
      className="app-screen flex items-center justify-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <Loader2 className="h-7 w-7 animate-spin" style={{ color: "var(--muted)" }} />
    </div>
  );
}
