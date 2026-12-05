"use client";

import { useEffect, useRef } from "react";
import { useStorageClaimed } from "@/components/storage-claim";
import { storageClaimed } from "@/lib/viewer-storage";

/**
 * A studio's form not run yet, kept in this tab (sessionStorage, per person: viewer-storage.ts) under `key`: a reload
 * or a trip to another page brings it back. Read after hydration only, so the server's HTML and the first render
 * match. Never throws: blocked or full storage keeps nothing. `parse` gets the stored JSON value and gives back null for anything it doesn't trust.
 */
export function readKept<T>(key: string, parse: (v: unknown) => T | null): T | null {
  // Not before the page knows who is here: it could be someone else's.
  if (!storageClaimed()) return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Keep `value` under `key` (null takes it out). */
export function saveKept(key: string, value: unknown): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export const clearKept = (key: string) => saveKept(key, null);

/** Whether a form's value is saved: once it has moved from the page's start (a repeated mount effect saves nothing). */
export const keptSaves = (json: string, start: string, moved: boolean): boolean => moved || json !== start;

/** A string cut to `max` characters, or "" when it isn't a string. */
export const keptText = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Keeps `value` under `key` while it changes, and once after mount hands the kept one to `restore`. An empty value
 * (`empty`) takes the key out. The first render's value isn't saved until it changes: it is the page's start, not
 * what was typed (and React may run the effect twice on mount, which must not wipe a kept draft before it is read).
 */
export function useKeptDraft<T>(key: string, value: T, parse: (v: unknown) => T | null, restore: (d: T) => void, empty: (d: T) => boolean) {
  const json = JSON.stringify(value);
  const claimed = useStorageClaimed();
  const read = useRef(false);
  const start = useRef(json);
  const moved = useRef(false);
  const latest = useRef({ parse, restore });
  useEffect(() => {
    latest.current = { parse, restore };
  });
  useEffect(() => {
    if (read.current || !claimed) return;
    read.current = true;
    const kept = readKept(key, latest.current.parse);
    if (kept) latest.current.restore(kept);
  }, [key, claimed]);
  useEffect(() => {
    if (!keptSaves(json, start.current, moved.current)) return;
    moved.current = true;
    saveKept(key, empty(value) ? null : value);
    // `json` stands for `value`: only a real change saves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, json]);
}
