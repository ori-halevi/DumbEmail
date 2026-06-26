// Tiny inline SVG flags. We can't use 🇮🇱/🇺🇸 emoji because Windows ships no
// flag-emoji font, so those render as bare "IL"/"US" letters. Inline SVG renders
// identically everywhere and needs no network (good for a privacy-minded mail app).

const STAR = "#3c3b6e";
const RED = "#b22234";
const IL_BLUE = "#0038b8";

function IsraelFlag() {
  return (
    <svg viewBox="0 0 32 24" className="h-full w-full" aria-hidden>
      <rect width="32" height="24" fill="#fff" />
      <rect y="3" width="32" height="3" fill={IL_BLUE} />
      <rect y="18" width="32" height="3" fill={IL_BLUE} />
      <g fill="none" stroke={IL_BLUE} strokeWidth="1">
        <polygon points="16,7.5 12.1,14.25 19.9,14.25" />
        <polygon points="16,16.5 12.1,9.75 19.9,9.75" />
      </g>
    </svg>
  );
}

function UsaFlag() {
  // 13 stripes (red over a white field) + a blue canton with a sprinkle of stars.
  const stripeH = 24 / 13;
  const reds = [0, 2, 4, 6, 8, 10, 12];
  const starRows = [2.2, 5, 7.8, 10.6];
  const starCols = [1.6, 4, 6.4, 8.8, 11.2];
  return (
    <svg viewBox="0 0 32 24" className="h-full w-full" aria-hidden>
      <rect width="32" height="24" fill="#fff" />
      {reds.map((i) => (
        <rect key={i} y={i * stripeH} width="32" height={stripeH} fill={RED} />
      ))}
      <rect width="13" height={stripeH * 7} fill={STAR} />
      {starRows.map((cy, r) =>
        starCols
          .filter((_, c) => (r % 2 === 0 ? c % 2 === 0 : c % 2 === 1))
          .map((cx, c) => <circle key={`${r}-${c}`} cx={cx} cy={cy} r="0.5" fill="#fff" />),
      )}
    </svg>
  );
}

// Rounded little flag chip. `code` null → caller renders its own fallback (globe).
export function Flag({ code, className = "" }: { code: "il" | "us"; className?: string }) {
  return (
    <span
      className={`inline-block overflow-hidden rounded-[3px] ${className}`}
      style={{ border: "1px solid var(--border)", lineHeight: 0 }}
    >
      {code === "il" ? <IsraelFlag /> : <UsaFlag />}
    </span>
  );
}
