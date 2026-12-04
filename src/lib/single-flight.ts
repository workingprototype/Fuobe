import { useCallback, useEffect, useRef } from "react";

/**
 * One run at a time: a call while the last one is still pending gets that same promise back (a double click, or Enter
 * while the button's own run starts, sends once). Once it settles the next call runs again.
 */
export function singleFlight<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
  let pending: Promise<R> | null = null;
  return (...args: A) => {
    if (pending) return pending;
    const p = (async () => fn(...args))();
    pending = p;
    const clear = () => {
      if (pending === p) pending = null;
    };
    p.then(clear, clear);
    return p;
  };
}

/** singleFlight for a component's run function: always calls the latest `fn`, and one stays pending at a time. */
export function useSingleFlight<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  const flight = useRef<((...args: A) => Promise<R>) | null>(null);
  return useCallback((...args: A) => (flight.current ??= singleFlight((...a: A) => latest.current(...a)))(...args), []);
}
