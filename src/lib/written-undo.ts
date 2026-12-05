/** "Write it for me" with a way back: the words a writer replaced, and what it wrote in their place. */
export interface Written<T extends Record<string, string>> {
  wrote: T;
  before: T;
  /** Who wrote the words before (shown under the box). */
  by: string | null;
}

/**
 * What Undo puts back: nothing once the main box no longer holds what was written (the person has typed since);
 * otherwise the words before, in every field that still holds what was written.
 */
export function wordsBefore<T extends Record<string, string>>(w: Written<T> | null | undefined, now: T, main: keyof T): Partial<T> | null {
  if (!w || now[main] !== w.wrote[main] || w.before[main] === w.wrote[main]) return null;
  const back: Partial<T> = {};
  for (const k of Object.keys(w.before) as (keyof T)[]) if (now[k] === w.wrote[k]) back[k] = w.before[k];
  return back;
}

/** Ctrl+Z or ⌘Z alone (not with Shift: that is redo). */
export const isUndoKey = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean =>
  (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z";
