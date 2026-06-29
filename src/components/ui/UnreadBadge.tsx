// Unread-count pill. Two contexts:
//  - inline (default): trailing pill on a chat/topic list row
//  - floating: overlay badge anchored to the top-corner of an avatar (the rail)
// Renders nothing when count <= 0; caps the label at 99+.
export function UnreadBadge({
  count,
  muted = false,
  floating = false,
}: {
  count: number;
  muted?: boolean;
  floating?: boolean;
}) {
  if (count <= 0) return null;
  const label = count > 99 ? "99+" : count;
  const bg = muted ? "var(--muted)" : "var(--accent)";
  if (floating) {
    return (
      <span
        className="absolute -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[0.625rem] font-bold text-white"
        style={{ background: bg, insetInlineEnd: 0 }}
      >
        {label}
      </span>
    );
  }
  return (
    <span
      className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold text-white"
      style={{ background: bg }}
    >
      {label}
    </span>
  );
}
