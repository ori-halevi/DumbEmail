// Instant Suspense fallback for the conversation route. Without it, navigating
// INTO a chat leaves the PREVIOUS chat frozen on screen for the whole force-dynamic
// server round-trip — up to several seconds — because React holds the old tree until
// the new one is ready. A content-SHAPED skeleton (header + a few ghost bubbles) makes
// the swap feel like the chat is materializing, not a blank wait; the real chat (from
// the local snapshot/OPFS, then the relay) paints over it within a frame or two.

// Alternating in/out ghost bubbles with varied widths, so it reads as a conversation.
const BUBBLES: { out: boolean; w: string }[] = [
  { out: false, w: "62%" },
  { out: true, w: "48%" },
  { out: false, w: "72%" },
  { out: false, w: "40%" },
  { out: true, w: "58%" },
  { out: false, w: "66%" },
];

export default function ChatLoading() {
  return (
    <div
      className="app-screen chat-wallpaper relative mx-auto flex w-full max-w-2xl flex-col"
      style={{ backgroundColor: "var(--chat-bg)" }}
    >
      {/* Header bar */}
      <div
        className="flex items-center gap-3 px-3 py-2.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <div className="dumb-skeleton h-9 w-9 shrink-0 rounded-full" />
        <div className="flex flex-col gap-1.5">
          <div className="dumb-skeleton h-3 w-32 rounded" />
          <div className="dumb-skeleton h-2.5 w-20 rounded" />
        </div>
      </div>

      {/* Ghost bubbles */}
      <div className="flex flex-1 flex-col gap-2.5 overflow-hidden px-3 py-4">
        {BUBBLES.map((b, i) => (
          <div key={i} className={`flex ${b.out ? "justify-end" : "justify-start"}`}>
            <div
              className="dumb-skeleton h-9 rounded-2xl"
              style={{ width: b.w, maxWidth: "80%" }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
