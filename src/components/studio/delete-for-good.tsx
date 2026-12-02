"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useGenerationActions } from "@/lib/api";
import type { Generation } from "@/lib/catalog/types";
import { createDeleteLater, DELETE_WAIT_MS } from "@/lib/delete-later";

/**
 * An account's "Delete for good…" on a result (its ⋯ menu, in any feed or the viewer): an account has no Trash, so it
 * is asked first. Once confirmed the results leave the lists and the deletes wait a moment with Undo, then go; leaving
 * the page meanwhile sends them at once. One host (in the app's providers) answers every menu.
 */

const EVENT = "fuobe:delete-for-good";

interface Ask {
  gs: Generation[];
  after?: () => void;
}

/** Ask before an account's results are deleted for good; `after` runs once it's confirmed (a viewer closes). */
export function askDeleteForGood(gs: Generation[], after?: () => void): void {
  if (gs.length) window.dispatchEvent(new CustomEvent<Ask>(EVENT, { detail: { gs, after } }));
}

const running = (g: Generation) => g.status === "queued" || g.status === "running";

const listeners = new Set<() => void>();
/** What the page does once a wait is over (the host's own actions); before it mounts, a plain delete. */
let sendNow: (ids: string[]) => void = (ids) => ids.forEach((id) => void fetch(deleteUrl(id), { method: "DELETE" }).catch(() => {}));
const deleteUrl = (id: string) => `/api/generations/${encodeURIComponent(id)}?forever=1`;

const queue = createDeleteLater({
  waitMs: DELETE_WAIT_MS,
  onChange: () => listeners.forEach((l) => l()),
  send: (ids, leaving) => {
    // Leaving the page: every delete at once, kept alive past the page (a loop of awaits would stop with it).
    if (leaving) ids.forEach((id) => void fetch(deleteUrl(id), { method: "DELETE", keepalive: true }).catch(() => {}));
    else sendNow(ids);
  },
});

const EMPTY: ReadonlySet<string> = new Set();

/** The results waiting to be deleted for good: lists leave them out until they go (or come back with Undo). */
export function useDeletingIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    queue.waiting,
    () => EMPTY,
  );
}

export function DeleteForGoodHost() {
  const actions = useGenerationActions();
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    const on = (e: Event) => setAsk((e as CustomEvent<Ask>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  // The deletes go through the page's own actions (their refusal is said, the lists refresh).
  useEffect(() => {
    sendNow = (ids) =>
      void actions.deleteOwn(ids.map((id) => ({ id }) as Generation)).then((done) => done && toast(done === 1 ? "Deleted for good" : `Deleted ${done} for good`, { id: "delete-for-good" }));
  }, [actions]);
  // Closing the tab, reloading or going to another site during the wait: the deletes go now.
  useEffect(() => {
    const flush = () => queue.flush();
    const hidden = () => document.visibilityState === "hidden" && queue.flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  const n = ask?.gs.length ?? 0;
  const active = ask?.gs.some(running) ?? false;
  return (
    <AlertDialog open={!!ask} onOpenChange={(v) => !v && setAsk(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {n === 1 ? "this for good" : `${n} results for good`}?</AlertDialogTitle>
          <AlertDialogDescription>
            {n === 1 ? "It's" : "They're"} removed with {n === 1 ? "its" : "their"} files. You have a few seconds to undo.
            {active && (n === 1 ? " It's still running, so it's stopped first." : " Any still running are stopped first.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (!ask) return;
              const ids = ask.gs.map((g) => g.id);
              const token = queue.schedule(ids);
              actions.hide(ids);
              toast(n === 1 ? "Deleting for good" : `Deleting ${n} for good`, {
                id: "delete-for-good",
                duration: DELETE_WAIT_MS,
                action: {
                  label: "Undo",
                  onClick: () => {
                    if (!queue.undo(token)) return;
                    actions.refresh();
                    toast(n === 1 ? "Kept" : `Kept all ${n}`, { id: "delete-for-good" });
                  },
                },
              });
              ask.after?.();
            }}
          >
            Delete for good
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
