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
  /** Add an item, never remove it — what a drag across the list does. */
  add: (id: string, value: V) => void;
  /** Take one out, for a drag that is clearing rather than selecting. */
  remove: (id: string) => void;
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

  // Separate from `toggle` on purpose: a finger sliding over the same row
  // twice (which happens constantly) must not take it back off.
  const add = useCallback((id: string, value: V) => {
    setSelected((prev) => {
      if (prev.has(id)) return prev;
      const next = new Map(prev);
      next.set(id, value);
      return next;
    });
    setActive(true);
  }, []);

  // Like `toggle`'s removing half, including leaving selection mode when the
  // last one goes — a stroke that clears everything should end in the same
  // place as clearing them one by one.
  const remove = useCallback((id: string) => {
    setSelected((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      if (next.size === 0) setActive(false);
      return next;
    });
  }, []);

  const exit = useCallback(() => {
    setActive(false);
    setSelected(new Map());
  }, []);

  return { active, selected, start, enter, toggle, add, remove, exit };
}
