"use client";

import { useCallback, useSyncExternalStore } from "react";
import { storageClaimed, subscribeClaim } from "@/lib/viewer-storage";

/** A small id list kept in localStorage and shared live across components and tabs (recent and starred models). */
const listeners = new Map<string, Set<() => void>>();
const cache = new Map<string, { raw: string | null; value: string[] }>();
const EMPTY: string[] = [];

/** The list stored under this key (the same array until it changes; the shared empty one when there is none). */
export function readStoredList(key: string): string[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {}
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.value;
  let value = EMPTY;
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : EMPTY;
    // Nothing stored is the server's own value: no re-render after hydration.
    value = list.length ? list : EMPTY;
  } catch {}
  cache.set(key, { raw, value });
  return value;
}

export function writeStoredList(key: string, next: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {}
  listeners.get(key)?.forEach((l) => l());
}

export function useStoredList(key: string): [string[], (update: (prev: string[]) => string[]) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      let set = listeners.get(key);
      if (!set) listeners.set(key, (set = new Set()));
      set.add(cb);
      const onStorage = (e: StorageEvent) => e.key === key && cb();
      window.addEventListener("storage", onStorage);
      return () => {
        set.delete(cb);
        window.removeEventListener("storage", onStorage);
      };
    },
    () => readStoredList(key),
    () => EMPTY,
  );
  const update = useCallback((fn: (prev: string[]) => string[]) => writeStoredList(key, fn(readStoredList(key))), [key]);
  return [value, update];
}

/** A stored choice read back: the stored value when it is one of `allowed`, else the fallback (nothing, junk, an old value). */
export function readStoredChoice<T extends string>(raw: string | null | undefined, allowed: readonly T[], fallback: T): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * A choice kept in this browser (a key under PERSON_LOCAL_PREFIXES, so it is the person's own and goes when they sign
 * out), shared live across components and tabs. Read once the page knows who is here; the server render and the first
 * render in the browser use the fallback, so they match.
 */
export function useStoredChoice<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (v: T) => void] {
  const subscribe = useCallback(
    (cb: () => void) => {
      let set = listeners.get(key);
      if (!set) listeners.set(key, (set = new Set()));
      set.add(cb);
      const onStorage = (e: StorageEvent) => e.key === key && cb();
      window.addEventListener("storage", onStorage);
      const offClaim = subscribeClaim(cb);
      return () => {
        set.delete(cb);
        window.removeEventListener("storage", onStorage);
        offClaim();
      };
    },
    [key],
  );
  const value = useSyncExternalStore(
    subscribe,
    () => (storageClaimed() ? readStoredChoice(readRaw(key), allowed, fallback) : fallback),
    () => fallback,
  );
  const update = useCallback(
    (v: T) => {
      try {
        localStorage.setItem(key, v);
      } catch {}
      listeners.get(key)?.forEach((l) => l());
    },
    [key],
  );
  return [value, update];
}

export const RECENT_MODELS = "fuobe.recentModels";
export const STARRED_MODELS = "fuobe.starredModels";
