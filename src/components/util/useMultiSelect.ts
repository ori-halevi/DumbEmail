import { useCallback, useState } from "react";

// Telegram-style multi-select state shared by the chat lists (contacts, groups,
// topics). Keyed by id; each id carries a value `V` so a screen can tag what was
// picked (e.g. "contact" | "group"). Use `true` when no tag is needed.
export type MultiSelect<V> = {
  /** Whether selection mode is active (the selection bar is showing). */
  active: boolean;
  /** Selected ids → their tag value. */
  selected: Map<string, V>;
  /** Enter selection mode with no items picked yet (e.g. a "select" menu action). */
  start: () => void;
  /** Start selection mode with a single item. */
  enter: (id: string, value: V) => void;
  /** Add or remove an item; auto-leaves selection mode when the last is removed. */
  toggle: (id: string, value: V) => void;
  /** Clear the selection and leave selection mode. */
  exit: () => void;
};

export function useMultiSelect<V = true>(): MultiSelect<V> {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<Map<string, V>>(new Map());

  const start = useCallback(() => {
    setActive(true);
    setSelected(new Map());
  }, []);

  const enter = useCallback((id: string, value: V) => {
    setActive(true);
    setSelected(new Map([[id, value]]));
  }, []);

  const toggle = useCallback((id: string, value: V) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, value);
      if (next.size === 0) setActive(false);
      return next;
    });
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    setSelected(new Map());
  }, []);

  return { active, selected, start, enter, toggle, exit };
}
