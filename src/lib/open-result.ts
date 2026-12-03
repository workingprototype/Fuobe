import { useSyncExternalStore, type ComponentType } from "react";
import type { OutputActionGroup, OutputActionId } from "@/lib/output-actions";

/*
 * The result open in the viewer, for the search palette: its actions head the palette as "In this result", so typing
 * "upscale" runs Upscale on it. The viewer puts it here while it is open and takes it away when it closes; the newest
 * viewer wins while two are open. Nothing leaves the browser.
 */

export interface OpenResultAction {
  id: OutputActionId;
  label: string;
  group?: OutputActionGroup;
  shortcut?: string;
  destructive?: boolean;
  icon?: ComponentType<{ className?: string }>;
}

export interface OpenResult {
  /** What the result is called ("Image · Nano Banana"). */
  title: string;
  /** In the viewer's order: its first actions, then the rest. */
  actions: readonly OpenResultAction[];
  /** Runs one, as the viewer's own button would. */
  run(id: OutputActionId): void;
}

let stack: OpenResult[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Puts a result in the palette; the returned function takes it away again. */
export function showOpenResult(r: OpenResult): () => void {
  stack = [...stack, r];
  emit();
  return () => {
    if (!stack.includes(r)) return;
    stack = stack.filter((x) => x !== r);
    emit();
  };
}

export function currentOpenResult(): OpenResult | null {
  return stack.at(-1) ?? null;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** The result open in the viewer now, or null. */
export function useOpenResult(): OpenResult | null {
  return useSyncExternalStore(subscribe, currentOpenResult, () => null);
}

/** How many actions "In this result" lists before anything is typed. */
export const RESULT_ACTIONS_SHOWN = 6;

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The actions a query finds: every word typed starts a word of the action's name or section ("ups" finds Upscale,
 * "sound" the Sound section's). Names that start with the query come first; otherwise the viewer's order. Nothing
 * typed: the first `max`.
 */
export function resultActionHits<T extends Pick<OpenResultAction, "label" | "group">>(actions: readonly T[], query: string, max = RESULT_ACTIONS_SHOWN): T[] {
  const q = words(query);
  if (!q.length) return actions.slice(0, max);
  const lead = query.trim().toLowerCase();
  return actions
    .map((a, i) => ({ a, i, w: words(`${a.label} ${a.group ?? ""}`) }))
    .filter(({ w }) => q.every((x) => w.some((y) => y.startsWith(x))))
    .sort((x, y) => Number(y.a.label.toLowerCase().startsWith(lead)) - Number(x.a.label.toLowerCase().startsWith(lead)) || x.i - y.i)
    .map(({ a }) => a);
}
