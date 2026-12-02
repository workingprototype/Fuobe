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
