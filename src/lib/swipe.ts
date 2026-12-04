/** The viewer's one-finger swipes on a touch screen (src/components/studio/viewer.tsx). Pure, so they're testable. */

export type SwipeOutcome = "prev" | "next" | "close" | null;

/** Distances in px, times in ms. */
export const SWIPE = {
  /** A quick flick sideways this far browses. */
  flick: 50,
  /** A slower drag sideways this far browses too (the picture has followed the finger all the way). */
  drag: 100,
  /** A quick swipe down this far closes. */
  close: 80,
  /** What counts as quick. */
  quick: 600,
  /** How much more one way than the other a swipe must go to count as that way. */
  ratio: 1.5,
  /** How far a finger moves before the swipe is taken as sideways or down. */
  lock: 8,
} as const;

/** What a swipe does when the finger lifts: browse, close, or nothing (the picture springs back). */
export function swipeOutcome(s: { dx: number; dy: number; ms: number; zoomed: boolean; hasPrev: boolean; hasNext: boolean }): SwipeOutcome {
  if (s.zoomed) return null;
  const ax = Math.abs(s.dx);
  const ay = Math.abs(s.dy);
  if (s.dy > SWIPE.close && ay > ax * SWIPE.ratio && s.ms < SWIPE.quick) return "close";
  if (ax < ay * SWIPE.ratio) return null;
  if (!(ax >= SWIPE.drag || (ax >= SWIPE.flick && s.ms < SWIPE.quick))) return null;
  if (s.dx < 0) return s.hasNext ? "next" : null;
  return s.hasPrev ? "prev" : null;
}

/** How far the picture follows a sideways drag: all the way, or a third of it where there is nothing that way. */
export function swipeFollow(dx: number, hasPrev: boolean, hasNext: boolean): number {
  return (dx < 0 ? hasNext : hasPrev) ? dx : dx / 3;
}

/** Which way a moving finger is going, once it has gone far enough to tell. */
export function swipeAxis(dx: number, dy: number): "x" | "y" | null {
  if (Math.hypot(dx, dy) < SWIPE.lock) return null;
  return Math.abs(dx) > Math.abs(dy) ? "x" : "y";
}

/** Where a video's own controls sit: the bottom of the clip (a drag there scrubs, never browses or closes). */
export const VIDEO_CONTROLS_PX = 56;
