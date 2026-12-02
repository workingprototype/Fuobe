"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { createDeleteLater, DELETE_WAIT_MS, type DeleteLater } from "@/lib/delete-later";

/*
 * A delete with a moment to undo (src/lib/delete-later.ts): the items leave the list at once, a toast offers Undo for
 * a few seconds, then the delete is sent. Leaving the page meanwhile (closing the tab, reloading, going to another site
 * or app) sends it at once, so `deleteFn` is told it is leaving and sends with fetch's keepalive.
 */

export type DeleteFn = (ids: string[], o: { leaving: boolean }) => void;

export interface DeleteStore {
  queue: DeleteLater;
  subscribe: (cb: () => void) => () => void;
  /** What sends the deletes (the latest one a component gave). */
  use: (fn: DeleteFn) => void;
}

/** A wait list of its own. While anything waits, leaving the page sends it. */
export function createDeleteStore(waitMs = DELETE_WAIT_MS): DeleteStore {
  const listeners = new Set<() => void>();
  let send: DeleteFn = () => {};
  let watching = false;
  const flush = () => queue.flush();
  const hidden = () => document.visibilityState === "hidden" && queue.flush();
  const watch = (on: boolean) => {
    if (on === watching || typeof window === "undefined") return;
    watching = on;
    if (on) {
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", hidden);
    } else {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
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
  return useWaiting(sharedStore(key));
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
  /** The toast while it waits, and after Undo. */
  pendingText?: (n: number) => string;
  keptText?: (n: number) => string;
}

export const defaultPendingText = (n: number) => (n === 1 ? "Deleting" : `Deleting ${n}`);
export const defaultKeptText = (n: number) => (n === 1 ? "Kept" : `Kept all ${n}`);

/**
 * `remove(ids)`: hide them, show "Deleting" with Undo, and send `deleteFn(ids, { leaving })` once the wait ends or the
 * page is left. `waiting` is the ids still waiting (leave them out of a list).
 */
export function useDeleteWithUndo(deleteFn: DeleteFn, opts: DeleteWithUndoOptions = {}) {
  const waitMs = opts.waitMs ?? DELETE_WAIT_MS;
  const [own] = useState(() => (opts.key ? null : createDeleteStore(waitMs)));
  const store = own ?? sharedStore(opts.key!, waitMs);
  useEffect(() => store.use(deleteFn), [store, deleteFn]);
  const waiting = useWaiting(store);
  const toastId = opts.toastId ?? opts.key ?? "delete-with-undo";
  const remove = (ids: string[]): number => {
    const n = ids.length;
    const token = store.queue.schedule(ids);
    opts.hide?.(ids);
    toast((opts.pendingText ?? defaultPendingText)(n), {
      id: toastId,
      duration: waitMs,
      action: {
        label: "Undo",
        onClick: () => {
          if (!store.queue.undo(token)) return;
          opts.restore?.(ids);
          toast((opts.keptText ?? defaultKeptText)(n), { id: toastId });
        },
      },
    });
    return token;
  };
  return { remove, waiting, undo: store.queue.undo, flush: store.queue.flush };
}
