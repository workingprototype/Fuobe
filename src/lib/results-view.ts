/**
 * How a studio's results show (src/components/studio/feed.tsx): Grid, one square tile per result (the usual view); List,
 * one compact row per run; Large, each run as a block with its title, its details and its results at full size. The
 * choice is this browser's, shared by every studio (src/components/studio/results-view.tsx keeps it). Pure, so the
 * rules are tested without a browser.
 */

import type { Generation } from "./catalog/types";
import { isLayered, shownOutputs } from "./output-actions";
import { tileCount } from "./run-stage";

export type ResultsView = "grid" | "list" | "large";

/** The usual view: what a browser that never picked one shows. */
export const DEFAULT_RESULTS_VIEW: ResultsView = "grid";

/** Where the choice is kept in this browser. */
export const RESULTS_VIEW_KEY = "fuobe.results.view";

/** The switch's choices, in its order, with their words. */
export const RESULTS_VIEWS: readonly { id: ResultsView; label: string; hint: string }[] = [
  { id: "grid", label: "Grid", hint: "Every result as a tile" },
  { id: "list", label: "List", hint: "One row for each run" },
  { id: "large", label: "Large", hint: "Each run at full size" },
];

/** A kept choice as a view: anything else (nothing kept, an old or broken value) is the usual view. */
export function parseResultsView(raw: unknown): ResultsView {
  return raw === "grid" || raw === "list" || raw === "large" ? raw : DEFAULT_RESULTS_VIEW;
}

/** One tile of the Grid: a result, a place for a result on its way, or a run that made nothing. */
export type GridTile =
  | { kind: "result"; g: Generation; /** The output it shows. */ index: number; /** Layers of one picture, as one stacked tile. */ layered: boolean }
  | { kind: "pending"; g: Generation; /** Its place among the results asked for. */ slot: number }
  | { kind: "failed"; g: Generation };

/**
 * A run's tiles in the Grid, in its results' order: each result it shows (layers of one picture as one tile), a tile
 * for each result asked for while it is on its way (so the results take the room kept for them, and nothing below
 * moves), and one tile for a run that failed or was stopped.
 */
export function runTiles(g: Generation): GridTile[] {
  if (g.status === "queued" || g.status === "running") return Array.from({ length: tileCount(g.request.params?.numOutputs) }, (_, slot) => ({ kind: "pending", g, slot }));
  if (g.status === "failed" || g.status === "canceled") return [{ kind: "failed", g }];
  if (g.status !== "succeeded") return [];
  if (isLayered(g)) return [{ kind: "result", g, index: 0, layered: true }];
  return shownOutputs(g).map((index) => ({ kind: "result", g, index, layered: false }));
}

/** The whole Grid: every run's tiles kept together, in the feed's order (newest run first). */
export function gridTiles(items: readonly Generation[]): GridTile[] {
  return items.flatMap(runTiles);
}

/** A List row shows this many of a run's results at most; the rest open from them in the viewer. */
export const LIST_THUMBS = 4;

/** A finished run's thumbnails in its List row: the first few of its results, and how many more it has. */
export function listThumbs(g: Generation): { shown: number[]; more: number } {
  if (g.status !== "succeeded") return { shown: [], more: 0 };
  const all = isLayered(g) ? [0] : shownOutputs(g);
  return { shown: all.slice(0, LIST_THUMBS), more: Math.max(0, all.length - LIST_THUMBS) };
}
