"use client";

import { useEffect, useEffectEvent } from "react";
import { useCreateGeneration, useHydrated, usePlaceName, useStatus } from "@/lib/api";
import { placeOf } from "@/lib/place-name";
import type { Generation } from "@/lib/catalog/types";
import { runOnSiteAction, type TroubleAction } from "@/lib/diagnose";
import { toastError } from "@/lib/refusals";
import { firstShow } from "@/lib/remote-place";
import { askSiteFallback, useSetSiteFallback } from "@/lib/site-fallback";
import { asksSiteFallback, movedWords, siteRunOf, siteRunRequest } from "@/lib/site-run";
import type { TroubleHandlers } from "./trouble";

/**
 * "Run on {Place}" on a run that failed on the person's own GPU or key (hosted runs), the same on every card that shows a
 * failed run (a studio's feed, the Library, a tool page): the button first among the run's own, while this studio's GPUs
 * take it (src/lib/site-run.ts siteRunOf), and what a press does (the run made there once). After the first press on a
 * run its own GPU couldn't make, the account is asked once whether it should go there by itself next time.
 *
 * With a linked Fuobe as the place, a press sends the run with nothing shown: a Fuobe that has something to show of the
 * run first answers with its card, and the run is made at the press on that card (the question is asked only after a
 * run that went straight through). A run that failed while the answer is yes, and that the linked Fuobe would take once
 * its lines are read (`moveAsks`), is sent the same way once, by itself: its card opens.
 *
 * `actions(own)`: the run's buttons with the offer first. `more`: the handler for RunTroubleActions. `moved`: the words
 * for a run that went there by itself (null otherwise).
 */
export function useSiteRun(g: Generation): { actions: (own: TroubleAction[]) => TroubleAction[]; more: TroubleHandlers; moved: string | null; offered: boolean } {
  const create = useCreateGeneration();
  const own = usePlaceName();
  const status = useStatus().data;
  const hydrated = useHydrated();
  // A linked Fuobe is the other place (signed in or not: the sign-in card comes first, and the run goes after it).
  const remote = hydrated && !status?.viewer?.hosted && status?.viewer?.kind !== "guest" ? status?.remote : undefined;
  const site = own ?? (remote ? placeOf(remote.placeName) : null);
  const viewer = remote ? { kind: "account", hosted: true, siteFallback: remote.auto } : status?.viewer;
  const setFallback = useSetSiteFallback();
  const run = siteRunOf(g, !!site, remote ? undefined : status?.viewer?.pool, !!remote);
  const offer = run && site ? runOnSiteAction(site.label) : null;
  const press = () => {
    if (!run) return;
    create.mutate(siteRunRequest(g, run), {
      onSuccess: () => {
        if (site && asksSiteFallback(viewer, g)) askSiteFallback(site, (on) => setFallback.mutate(on));
      },
      onError: (e) => toastError(e),
    });
  };
  const pressOnce = useEffectEvent(() => {
    let kept: Storage | null = null;
    try {
      kept = window.localStorage;
    } catch {
      // Nowhere to keep that it was shown: the offer stays on the tile.
    }
    if (firstShow(g.id, kept)) press();
  });
  const asks = !!g.moveAsks && !!run && remote?.state === "linked" && remote.auto === "on";
  useEffect(() => {
    if (asks) pressOnce();
  }, [asks]);
  return {
    offered: !!offer,
    actions: (own) => (offer ? [offer, ...own] : own),
    more: { onRunOnSite: press },
    moved: site ? movedWords(g, site.text) : null,
  };
}

/** The words of a failed run that went to this studio's GPUs by itself (or is on its way there), else null. */
export function useMovedWords(g: Pick<Generation, "movedTo" | "moving">): string | null {
  const site = usePlaceName();
  return site ? movedWords(g, site.text) : null;
}
