import { useCallback, useEffect, useRef } from "react";

// A stable function identity that always invokes the latest callback —
// avoids stale closures without re-creating handlers on every render.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useCallbackRef<T extends (...args: any[]) => any>(cb: T): T {
  const ref = useRef(cb);
  useEffect(() => {
    ref.current = cb;
  });
  return useCallback(((...args: unknown[]) => ref.current(...args)) as T, []);
}
