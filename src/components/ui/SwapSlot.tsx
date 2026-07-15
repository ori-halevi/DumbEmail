import type { ReactNode } from "react";

// Two dressings that take turns in the same spot, without the box resizing as they
// swap. Both are laid into the SAME grid cell, so the slot always measures the
// bigger of the pair and holds that size in either state.
//
// That's the whole point: there is no height to pick here, and none to keep in sync
// later when either dressing changes. Whatever the two contents happen to measure,
// "before" and "after" measure the same, so a swap can't reflow the rows beneath it.
//
// The dressing that's off keeps its space but leaves the tab order, the a11y tree
// and hit-testing — `visibility`, never `display`, which would surrender the space
// and bring the jump straight back.
export function SwapSlot({
  showAlt,
  className = "",
  children,
  alt,
}: {
  /** Show `alt` in place of `children`. */
  showAlt: boolean;
  /** Applied to BOTH layers — they must lay their content out identically. */
  className?: string;
  /** The resting content. */
  children: ReactNode;
  /** What takes its place. */
  alt: ReactNode;
}) {
  return (
    <div className="grid">
      <SwapLayer off={showAlt} className={className}>
        {children}
      </SwapLayer>
      <SwapLayer off={!showAlt} className={className}>
        {alt}
      </SwapLayer>
    </div>
  );
}

function SwapLayer({
  off,
  className,
  children,
}: {
  off: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      // Both layers claim the one cell, so the grid sizes to the larger of them.
      className={`col-start-1 row-start-1 ${className}`}
      style={{ visibility: off ? "hidden" : "visible" }}
      aria-hidden={off}
      inert={off}
    >
      {children}
    </div>
  );
}
