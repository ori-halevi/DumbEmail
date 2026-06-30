// Suspense fallback for the topic-list / contact segment (the higher boundary inside
// the persisted chats layout) — fires during navigation INTO a contact. A row-shaped
// skeleton (avatar + two text lines) reads as "the list is loading" instead of a blank
// spinner, so the tap feels acknowledged immediately; the real list (from OPFS) paints
// over it.
const ROWS = [88, 70, 80, 60, 76, 66, 82];

export default function ContactLoading() {
  return (
    <div className="app-screen flex flex-col" style={{ background: "var(--chat-bg)" }}>
      {/* Header bar */}
      <div
        className="flex items-center gap-3 px-3 py-2.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <div className="dumb-skeleton h-9 w-9 shrink-0 rounded-full" />
        <div className="dumb-skeleton h-3 w-36 rounded" />
      </div>

      <div className="flex-1 overflow-hidden">
        {ROWS.map((w, i) => (
          <div
            key={i}
            className="flex items-center gap-3 px-3 py-3"
            style={{ borderBottom: "1px solid var(--border)" }}
          >
            <div className="dumb-skeleton h-11 w-11 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <div className="dumb-skeleton h-3 rounded" style={{ width: `${w}%` }} />
              <div className="dumb-skeleton h-2.5 rounded" style={{ width: `${w - 25}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
