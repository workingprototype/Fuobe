/** Arrow keys across the Library's cards, by where they sit on screen (masonry columns aren't in reading order). */

export type CardDir = "left" | "right" | "up" | "down";

export interface CardBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const ARROW_DIRS: Record<string, CardDir> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

/**
 * The card to move to from `from` in direction `dir`: the nearest one that way, a card in line with it first. Left and
 * right with nothing beside it (a list) go to the previous or next card. -1 when there is none.
 */
export function nextCard(boxes: CardBox[], from: number, dir: CardDir): number {
  const f = boxes[from];
  if (!f) return -1;
  const cx = (b: CardBox) => b.left + b.width / 2;
  const cy = (b: CardBox) => b.top + b.height / 2;
  const across = dir === "left" || dir === "right";
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const main = ((across ? cx(b) - cx(f) : cy(b) - cy(f)) * sign);
    if (main <= 1) return;
    const side = Math.abs(across ? cy(b) - cy(f) : cx(b) - cx(f));
    const score = main + side * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  if (best < 0 && across) {
    const i = from + sign;
    return i >= 0 && i < boxes.length ? i : -1;
  }
  return best;
}

/** Where a tile sits in a studio feed: its run (newest first) and its place among that run's results. */
export interface FeedAt {
  group: number;
  tile: number;
}

/**
 * Arrow keys across a studio feed, where each run is a row of its results (`counts`: how many each run shows, 0 for one
 * still running or failed). Left and right step through the tiles and on into the run before or after; up and down go
 * to the run above or below, at the same place in the row (or its last tile). Null when there is nothing that way.
 */
export function feedMove(key: string, at: FeedAt, counts: readonly number[]): FeedAt | null {
  const dir = ARROW_DIRS[key];
  if (!dir || !(at.tile >= 0 && at.tile < (counts[at.group] ?? 0))) return null;
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  if (dir === "left" || dir === "right") {
    const tile = at.tile + sign;
    if (tile >= 0 && tile < counts[at.group]) return { group: at.group, tile };
  }
  for (let g = at.group + sign; g >= 0 && g < counts.length; g += sign) {
    const n = counts[g];
    if (!n) continue;
    if (dir === "right") return { group: g, tile: 0 };
    if (dir === "left") return { group: g, tile: n - 1 };
    return { group: g, tile: Math.min(at.tile, n - 1) };
  }
  return null;
}
