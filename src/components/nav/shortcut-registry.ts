"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { ShortcutGroup } from "@/lib/shortcuts";

/*
 * The keys pages add to the shortcuts sheet while they are mounted (lib/shortcuts.ts lists the ones known by route).
 * A page calls useShortcuts(group) with a stable group (a module constant, or memoised); it leaves the sheet when the
 * page unmounts.
 */

let groups: readonly ShortcutGroup[] = [];
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Adds `group` to the sheet; returns the function that takes it out again. */
export function addShortcuts(group: ShortcutGroup): () => void {
  groups = [...groups, group];
  listeners.forEach((l) => l());
  return () => {
    groups = groups.filter((g) => g !== group);
    listeners.forEach((l) => l());
  };
}

/** Lists `group` in the shortcuts sheet while the calling component is mounted. */
export function useShortcuts(group: ShortcutGroup | undefined): void {
  useEffect(() => (group ? addShortcuts(group) : undefined), [group]);
}

const EMPTY: readonly ShortcutGroup[] = [];

/** The groups pages have added, newest last. */
export function useAddedShortcuts(): readonly ShortcutGroup[] {
  return useSyncExternalStore(subscribe, () => groups, () => EMPTY);
}
