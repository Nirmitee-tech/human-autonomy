import { useLayoutEffect, useMemo, useRef } from 'react';

/** JSON with object keys sorted, so equal contents give equal keys. Never throws. */
export function stableKey(value: unknown): string {
  try {
    const json = JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === 'bigint') return `${v}n`;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      }
      return v;
    });
    return json ?? 'undefined';
  } catch {
    return `unserialisable:${String(value)}`;
  }
}

/** The same reference for as long as the contents stay equal, so hosts may pass fresh arrays each render. */
export function useStableContent<T>(value: T): T {
  const key = stableKey(value);
  // Keyed by content on purpose: `value` itself is a new reference on most renders.
  return useMemo(() => value, [key]);
}

/** A ref that always holds the latest committed value (for callbacks the host recreates each render). */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
