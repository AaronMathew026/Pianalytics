// The library or the practice record changed somewhere else in the app (files added, a sync that brought something):
// screens that show them read them again.
import { useEffect, useRef } from 'react';

const waiting = new Set<() => void>();
export const dataChanged = () => waiting.forEach((f) => f());

export function useDataChanged(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const f = () => ref.current();
    waiting.add(f);
    return () => void waiting.delete(f);
  }, []);
}
