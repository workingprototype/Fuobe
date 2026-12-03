"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { activeEntry, type NavEntry } from "@/lib/nav-model";
import { EXPLORE_KEY, parseExplored, parseRecent, RECENT_KEY, withExplored, withRecent } from "@/lib/nav-explore";

/** The kinds a visit counts for: a studio, a create tool, a preset hub (Apps, Camera motions, Effects). */
const EXPLORABLE: ReadonlySet<NavEntry["kind"]> = new Set<NavEntry["kind"]>(["studio", "create", "presets"]);

/**
 * The entry a page counts as explored: its studio, create tool or preset hub (a hub's modes and a studio's own pages
 * count as the studio: /audio/clean is Audio). Undefined for Home, the Library, Settings and other pages.
 */
export function exploredEntry(pathname: string, search: URLSearchParams): NavEntry | undefined {
  const e = activeEntry(pathname, search);
  return e && EXPLORABLE.has(e.kind) ? e : undefined;
}

// ---------------------------------------------------------------------------
// What this browser has explored, and what it opened last: localStorage only (no server, no cookie), every access
// guarded.

/** One stored list of entry ids, kept in step across tabs. */
function idStore(key: string, parse: (raw: string | null, seed?: string | null) => string[], add: (list: string[], id: string) => string[], seedKey?: string) {
  const listeners = new Set<() => void>();
  /** The last list read, kept while the stored text is the same, so a snapshot is the same array between renders. */
  let cached: { raw: string | null; seed: string | null; list: string[] } = { raw: null, seed: null, list: [] };
  const read = (): string[] | null => {
    let raw: string | null;
    let seed: string | null = null;
    try {
      raw = window.localStorage.getItem(key);
      // Not written yet: the list starts from another one (the first mark writes it).
      if (raw === null && seedKey) seed = window.localStorage.getItem(seedKey);
    } catch {
      return null;
    }
    if (raw !== cached.raw || seed !== cached.seed) cached = { raw, seed, list: parse(raw, seed) };
    return cached.list;
  };
  const mark = (id: string): void => {
    const list = read();
    if (!list) return;
    const next = add([...list], id);
    if (next.length === list.length && next.every((x, i) => x === list[i])) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return;
    }
    for (const l of listeners) l();
  };
  const subscribe = (onChange: () => void): (() => void) => {
    listeners.add(onChange);
    // Another tab changed it (or site data was cleared: key null).
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === key) onChange();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener("storage", onStorage);
    };
  };
  return { read, mark, subscribe };
}

const explored = idStore(EXPLORE_KEY, parseExplored, withExplored);
const recent = idStore(RECENT_KEY, parseRecent, withRecent, EXPLORE_KEY);

/**
 * The entry ids this browser has explored (oldest first), or null when storage can't be read (a private window,
 * blocked site data): then nothing about exploring is shown, rather than a count that never moves.
 */
export const readExplored = explored.read;
/** Notes an entry as explored. Quietly does nothing when storage is blocked or full. */
export const markExplored = explored.mark;
/** Calls `onChange` when the explored list changes here or in another tab; returns the unsubscribe. */
export const subscribeExplored = explored.subscribe;

/** The entry ids this browser opened, the least recent first (each visit moves its id to the end), or null. */
export const readRecent = recent.read;
/** Notes an entry as opened just now. */
export const markRecent = recent.mark;
export const subscribeRecent = recent.subscribe;

/** The explored ids, kept in step across tabs; null on the server, while hydrating, and when storage is blocked. */
export function useExplored(): string[] | null {
  return useSyncExternalStore(subscribeExplored, readExplored, () => null);
}

/** The ids opened, the least recent first; null on the server, while hydrating, and when storage is blocked. */
export function useRecent(): string[] | null {
  return useSyncExternalStore(subscribeRecent, readRecent, () => null);
}

/**
 * Marks each studio, create tool or preset hub explored, and opened last, as it is opened (rendered once by the chrome,
 * inside Suspense: it reads the URL). Renders nothing.
 */
export function ExploreTracker() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const e = exploredEntry(pathname, new URLSearchParams(search));
    if (!e) return;
    markExplored(e.id);
    markRecent(e.id);
  }, [pathname, search]);
  return null;
}
