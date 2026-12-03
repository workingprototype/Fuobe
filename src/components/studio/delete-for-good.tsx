"use client";

import { useEffect, useState } from "react";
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
import { sayInDeleteToast, useDeleteWithUndo, useWaitingDeletes } from "@/components/use-delete-with-undo";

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

/** One wait list for the whole page (and the toast it shows). */
const KEY = "delete-for-good";
const deleteUrl = (id: string) => `/api/generations/${encodeURIComponent(id)}?forever=1`;
const sentText = (n: number) => (n === 1 ? "Deleted for good" : `Deleted ${n} for good`);

/** The toast once the deletes answered: those done, and those the server didn't take (they show again). */
export function answeredText(done: number, failed: number): string {
  if (!failed) return sentText(done);
  if (!done) return failed === 1 ? "It couldn't be deleted. Try again." : `These ${failed} couldn't be deleted. Try again.`;
  return `${sentText(done)}. ${failed} couldn't be deleted. Try again.`;
}

/** The results waiting to be deleted for good: lists leave them out until they go (or come back with Undo). */
export function useDeletingIds(): ReadonlySet<string> {
  return useWaitingDeletes(KEY);
}

export function DeleteForGoodHost() {
  const actions = useGenerationActions();
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    const on = (e: Event) => setAsk((e as CustomEvent<Ask>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const del = useDeleteWithUndo(
    (ids, { leaving }) => {
      // Leaving the page (closing the tab, reloading, going to another site) or signing out: every delete at once, kept
      // alive past the page (a loop of awaits would stop with it). The toast says how it went once they answer; any the
      // server didn't take show again.
      if (leaving)
        return Promise.all(ids.map((id) => fetch(deleteUrl(id), { method: "DELETE", keepalive: true }).then((r) => r.ok || r.status === 404, () => false))).then((oks) => {
          const done = oks.filter(Boolean).length;
          if (done < oks.length) actions.refresh();
          sayInDeleteToast(KEY, answeredText(done, oks.length - done));
        });
      // Otherwise through the page's own actions (their refusal is said, the lists refresh).
      return actions.deleteOwn(ids.map((id) => ({ id }) as Generation)).then((done) => done && sayInDeleteToast(KEY, sentText(done)));
    },
    {
      key: KEY,
      hide: actions.hide,
      restore: () => actions.refresh(),
      pendingText: (n) => (n === 1 ? "Deleting for good" : `Deleting ${n} for good`),
      keptText: (n) => (n === 1 ? "Kept" : `Kept all ${n}`),
      goneText: (n) => (n === 1 ? "Already deleted for good" : `Already deleted ${n} for good`),
    },
  );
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
              del.remove(ask.gs.map((g) => g.id));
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
