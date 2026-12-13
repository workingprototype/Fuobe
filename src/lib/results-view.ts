/**
 * How a studio's results show (src/components/studio/feed.tsx): Grid, one square tile per result (the usual view); List,
 * one compact row per run; Large, each run as a block with its title, its details and its results at full size. The
 * choice is this browser's, shared by every studio (src/components/studio/results-view.tsx keeps it). Pure, so the
 * rules are tested without a browser.
 */

import type { Generation } from "./catalog/types";
import { nextCard, type CardBox, type CardDir } from "./card-nav";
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
 * moves), and one tile for a run that failed or was stopped. `expect`: how many results a run on its way will make,
 * when the feed knows better than its request (expectedTiles).
 */
export function runTiles(g: Generation, expect?: number): GridTile[] {
  if (g.status === "queued" || g.status === "running") return Array.from({ length: expect ?? tileCount(g.request.params?.numOutputs) }, (_, slot) => ({ kind: "pending", g, slot }));
  if (g.status === "failed" || g.status === "canceled") return [{ kind: "failed", g }];
  if (g.status !== "succeeded") return [];
  if (isLayered(g)) return [{ kind: "result", g, index: 0, layered: true }];
  return shownOutputs(g).map((index) => ({ kind: "result", g, index, layered: false }));
}

/**
 * A run's own settings that can change how many results it makes (Split's mono or each channel, and how many channels
 * its file has): the plain values among its request's extra settings. Files and lists are left out.
 */
function settingsOf(g: Generation): string {
  const extra = g.request.params?.extra ?? {};
  return JSON.stringify(
    Object.entries(extra)
      .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * How many tiles a run on its way keeps in the Grid: the results it asked for. A run that doesn't say (a tool that
 * makes a set, as Split makes its stems) keeps as many as the last finished run of the same model, mode and settings in
 * the feed made, so its results land in the room kept for them and the tiles after them stay where they are.
 */
export function expectedTiles(g: Generation, items: readonly Generation[]): number {
  const asked = g.request.params?.numOutputs;
  if (typeof asked === "number") return tileCount(asked);
  const mine = settingsOf(g);
  const like = items.find(
    (x) => x !== g && x.status === "succeeded" && x.modelId === g.modelId && x.op === g.op && typeof x.request.params?.numOutputs !== "number" && settingsOf(x) === mine,
  );
  return like ? tileCount(runTiles(like).length) : 1;
}

/**
 * The tiles a run on its way keeps, never fewer than it has shown (`shown`: the most so far, kept by the feed): a like run
 * that finishes or leaves the feed while it is going doesn't take its room away. Once it lands, its own results show.
 */
export function keptTiles(g: Generation, items: readonly Generation[], shown: number | undefined): number {
  return Math.max(expectedTiles(g, items), shown ?? 0);
}

/** The whole Grid: every run's tiles kept together, in the feed's order (newest run first). */
export function gridTiles(items: readonly Generation[]): GridTile[] {
  return items.flatMap((g) => runTiles(g, g.status === "queued" || g.status === "running" ? expectedTiles(g, items) : undefined));
}

/** The Grid's column counts, narrowest first: two on a phone, up to six (feed.tsx GRID_COLS). */
export const GRID_COLUMNS = [2, 3, 4, 5, 6] as const;

/** A tile that says why its run made nothing, or where it waits and what helps: two columns wide (the row on a phone). */
export function wideTile(t: GridTile): boolean {
  if (t.kind === "failed") return !!(t.g.error || (t.g.status === "failed" && (t.g.trouble || t.g.fix)));
  if (t.kind === "pending") return t.slot === 0 && t.g.status === "queued" && !!t.g.waiting;
  return false;
}

/**
 * Each tile's width in columns on a grid of `cols` columns: one, or two for a wide tile. A wide tile that doesn't fit in
 * what is left of its row would leave cells empty there: the tile before it widens to fill them, so no row has a gap
 * (and nothing moves out of its order).
 */
export function gridSpans(wide: readonly boolean[], cols: number): number[] {
  const spans: number[] = [];
  let col = 0;
  wide.forEach((w, i) => {
    const want = w ? Math.min(2, cols) : 1;
    if (col > 0 && col + want > cols) {
      spans[i - 1] += cols - col;
      col = 0;
    }
    spans.push(want);
    col = (col + want) % cols;
  });
  return spans;
}

/**
 * The arrow keys across the Grid: the nearest tile that way in the same row (left, right) or column (up, down) when
 * there is one, else the nearest that way at all (card-nav.ts nextCard). -1 when nothing is that way.
 */
export function gridMove(boxes: readonly CardBox[], from: number, dir: CardDir): number {
  const f = boxes[from];
  if (!f) return -1;
  const across = dir === "left" || dir === "right";
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  // Along the move, and across it (a tile in the same row or column shares at least half of the smaller one's side).
  const mid = (b: CardBox) => (across ? b.left + b.width / 2 : b.top + b.height / 2);
  const lo = (b: CardBox) => (across ? b.top : b.left);
  const size = (b: CardBox) => (across ? b.height : b.width);
  let best = -1;
  let bestGap = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const shared = Math.min(lo(b) + size(b), lo(f) + size(f)) - Math.max(lo(b), lo(f));
    if (shared < Math.min(size(b), size(f)) / 2) return;
    const gap = (mid(b) - mid(f)) * sign;
    if (gap > 1 && gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  });
  return best >= 0 ? best : nextCard([...boxes], from, dir);
}

/**
 * The result the Grid and the List offer "Keep going with this" for, above the results: the newest finished run's
 * first result. None while no run has finished, or for layers of one picture (as under a result in Large).
 */
export function keepGoingPick(items: readonly Generation[]): { g: Generation; index: number } | null {
  const g = items.find((x) => x.status === "succeeded");
  if (!g || isLayered(g)) return null;
  const shown = shownOutputs(g);
  return shown.length ? { g, index: shown[0] } : null;
}

/** A List row shows this many of a run's results at most; the rest open from them in the viewer. */
export const LIST_THUMBS = 4;

/** A finished run's thumbnails in its List row: the first few of its results, and how many more it has. */
export function listThumbs(g: Generation): { shown: number[]; more: number } {
  if (g.status !== "succeeded") return { shown: [], more: 0 };
  const all = isLayered(g) ? [0] : shownOutputs(g);
  return { shown: all.slice(0, LIST_THUMBS), more: Math.max(0, all.length - LIST_THUMBS) };
}
