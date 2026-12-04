"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { createDeleteLater, DELETE_WAIT_MS, DELETES_CHANNEL, type DeleteLater } from "@/lib/delete-later";

/*
 * A delete with a moment to undo (src/lib/delete-later.ts): the items leave the list at once, a toast offers Undo for
 * a few seconds, and the delete is sent when that toast closes (a paused toast keeps its Undo working). Leaving the page
 * meanwhile (closing the tab, reloading, going to another site or app) sends it at once, so `deleteFn` is told it is
 * leaving and sends with fetch's keepalive; the toast then drops Undo, and `deleteFn` says how it went once answered
 * (`say`).
 */

/** Return the sends' promise so signing out can wait for them (flushWaitingDeletes). Say the outcome with `say`. */
export type DeleteFn = (ids: string[], o: { leaving: boolean }) => unknown;

/** Sent anyway this long after the toast's own wait (a toast that never showed). */
export const DELETE_SAFETY_MS = 30_000;

export interface DeleteStore {
  queue: DeleteLater;
  subscribe: (cb: () => void) => () => void;
  /** What sends the deletes (the latest one a component gave). */
  use: (fn: DeleteFn) => void;
}

/** A wait list of its own. While anything waits, leaving the page (or another tab signing out) sends it. */
export function createDeleteStore(waitMs = DELETE_WAIT_MS): DeleteStore {
  const listeners = new Set<() => void>();
  let send: DeleteFn = () => {};
  let watching = false;
  let channel: BroadcastChannel | null = null;
  const flush = () => void queue.flush();
  const hidden = () => document.visibilityState === "hidden" && flush();
  const watch = (on: boolean) => {
    if (on === watching || typeof window === "undefined") return;
    watching = on;
    if (on) {
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", hidden);
      // Another tab is signing out: send these while the session still holds.
      try {
        channel = new BroadcastChannel(DELETES_CHANNEL);
        channel.onmessage = flush;
      } catch {}
    } else {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      channel?.close();
      channel = null;
    }
  };
  const queue: DeleteLater = createDeleteLater({
    waitMs,
    onChange: () => {
      watch(queue.waiting().size > 0);
      listeners.forEach((l) => l());
    },
    send: (ids, leaving) => send(ids, { leaving }),
  });
  return {
    queue,
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    use: (fn) => {
      send = fn;
    },
  };
}

const shared = new Map<string, DeleteStore>();
/** One wait list for every component that names this key. */
function sharedStore(key: string, waitMs?: number): DeleteStore {
  let s = shared.get(key);
  if (!s) shared.set(key, (s = createDeleteStore(waitMs)));
  return s;
}

const EMPTY: ReadonlySet<string> = new Set();

function useWaiting(store: DeleteStore): ReadonlySet<string> {
  return useSyncExternalStore(store.subscribe, store.queue.waiting, () => EMPTY);
}

/** The ids waiting under this key (left out of lists until they go, or back with Undo), from anywhere on the page. */
export function useWaitingDeletes(key: string): ReadonlySet<string> {
  // The same wait as useDeleteWithUndo's (whichever makes the store first sets it): a paused toast keeps its Undo.
  return useWaiting(sharedStore(key, DELETE_WAIT_MS + DELETE_SAFETY_MS));
}

export interface DeleteWithUndoOptions {
  /** Components that name the same key share one wait list (useWaitingDeletes reads it). */
  key?: string;
  waitMs?: number;
  /** One toast, replaced in place (defaults to the key). */
  toastId?: string;
  /** Take the items out of the lists at once. */
  hide?: (ids: string[]) => void;
  /** After Undo: bring them back. */
  restore?: (ids: string[]) => void;
  /** The toast while it waits (and once sent while it still showed, until the answer), after Undo, and Undo too late. */
  pendingText?: (n: number) => string;
  keptText?: (n: number) => string;
  goneText?: (n: number) => string;
}

export const defaultPendingText = (n: number) => (n === 1 ? "Deleting" : `Deleting ${n}`);
export const defaultKeptText = (n: number) => (n === 1 ? "Kept" : `Kept all ${n}`);
export const defaultGoneText = (n: number) => (n === 1 ? "Already deleted" : `Already deleted all ${n}`);

/** The deletes one toast holds: a second delete while it shows joins it, and its Undo keeps them all. */
interface Group {
  items: { token: number; ids: string[] }[];
  done: boolean;
  off: () => void;
}
const groups = new Map<string, Group>();

/** A toast with no Undo any more; its old close handlers are cleared too (an update keeps what it doesn't name). */
const SETTLED = { action: undefined, onAutoClose: undefined, onDismiss: undefined, duration: undefined } as const;

/** What the toast is shown with (sonner's `toast`; tests pass their own). */
export type ToastFn = (text: string, o: Record<string, unknown>) => unknown;

/** A word in a delete toast once its deletes answered ("Deleted for good"), unless another delete is waiting in it. */
export function sayInDeleteToast(toastId: string, text: string, show: ToastFn = toast as unknown as ToastFn): void {
  const g = groups.get(toastId);
  if (!g || g.done) show(text, { id: toastId, ...SETTLED });
}

/**
 * The toast and its Undo for one wait list: `remove(ids)` schedules them and shows "Deleting" with Undo; they are sent
 * when that toast closes, or sooner if the page is left. `say(text)` puts a word in the same toast unless a delete is
 * waiting in it.
 */
export function deleteWithUndo(store: DeleteStore, opts: DeleteWithUndoOptions = {}, show: ToastFn = toast as unknown as ToastFn) {
  const waitMs = opts.waitMs ?? DELETE_WAIT_MS;
  const toastId = opts.toastId ?? opts.key ?? "delete-with-undo";
  const { queue } = store;
  const count = (g: Group) => g.items.reduce((n, i) => n + i.ids.length, 0);
  const end = (g: Group) => {
    g.done = true;
    g.off();
  };
  const settle = (text: string) => show(text, { id: toastId, ...SETTLED });
  const send = (g: Group) => {
    if (g.done) return;
    end(g);
    g.items.forEach((i) => queue.now(i.token));
  };
  const pending = (g: Group) =>
    show((opts.pendingText ?? defaultPendingText)(count(g)), {
      id: toastId,
      duration: waitMs,
      action: {
        label: "Undo",
        onClick: (e: { preventDefault: () => void }) => {
          // The toast stays and says what happened.
          e.preventDefault();
          end(g);
          const kept = g.items.filter((i) => queue.undo(i.token));
          if (!kept.length) return void settle((opts.goneText ?? defaultGoneText)(count(g)));
          const ids = kept.flatMap((i) => i.ids);
          opts.restore?.(ids);
          settle((opts.keptText ?? defaultKeptText)(ids.length));
        },
      },
      // The toast closing (its time is up, or it was swiped or closed) sends them: a toast paused under the pointer or
      // the keyboard keeps its Undo working for as long as it shows.
      onAutoClose: () => send(g),
      onDismiss: () => send(g),
    });
  const remove = (ids: string[]): number => {
    const token = queue.schedule(ids);
    opts.hide?.(ids);
    let g = groups.get(toastId);
    if (!g || g.done || !g.items.some((i) => queue.has(i.token))) {
      const fresh: Group = { items: [], done: false, off: () => {} };
      // Sent without the toast closing (the page hidden or left, signing out, the safety wait): Undo goes, and the
      // toast keeps its words until the deletes answer (deleteFn says how it went).
      fresh.off = store.subscribe(() => {
        if (fresh.done || fresh.items.some((i) => queue.has(i.token))) return;
        end(fresh);
        settle((opts.pendingText ?? defaultPendingText)(count(fresh)));
      });
      groups.set(toastId, (g = fresh));
    }
    g.items.push({ token, ids: [...ids] });
    pending(g);
    return token;
  };
  const say = (text: string) => sayInDeleteToast(toastId, text, show);
  return { remove, say };
}

/**
 * `remove(ids)`: hide them, show "Deleting" with Undo, and send `deleteFn(ids, { leaving })` once that toast closes or
 * the page is left. `waiting` is the ids still waiting (leave them out of a list). `say(text)` puts a word in the same
 * toast unless a delete is waiting in it.
 */
export function useDeleteWithUndo(deleteFn: DeleteFn, opts: DeleteWithUndoOptions = {}) {
  const safety = (opts.waitMs ?? DELETE_WAIT_MS) + DELETE_SAFETY_MS;
  const [own] = useState(() => (opts.key ? null : createDeleteStore(safety)));
  const store = own ?? sharedStore(opts.key!, safety);
  useEffect(() => store.use(deleteFn), [store, deleteFn]);
  const waiting = useWaiting(store);
  const { remove, say } = deleteWithUndo(store, opts);
  return { remove, waiting, undo: store.queue.undo, flush: store.queue.flush, say };
}
