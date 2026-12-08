import { useEffect, useState } from "react";

/** A value that follows `value` after `ms` without change: use it in query keys so typing in a search box sends one request per pause, not one per key. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const h = setTimeout(() => setV(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}
