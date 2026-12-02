/** A press held on a touch screen (a card's long-press selects it). Scrolling or moving the finger cancels it. */

export const LONG_PRESS_MS = 500;
/** How far the finger may drift (px) and still be a press. */
export const LONG_PRESS_SLOP = 10;

export interface LongPress {
  down: (x: number, y: number, pointerType: string) => void;
  move: (x: number, y: number) => void;
  /** Finger up, the browser took the gesture (a scroll), or it left the card. */
  end: () => void;
  /** A touch is being held, or its press just fired: the context menu the same touch opens is not wanted. */
  active: () => boolean;
  /** After a press fired: true once, for the click the same touch makes, so it is ignored. */
  consume: () => boolean;
}

export function createLongPress(onPress: () => void): LongPress {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number } | null = null;
  let done = false;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    start = null;
  };
  return {
    down: (x, y, pointerType) => {
      stop();
      done = false;
      if (pointerType !== "touch") return;
      start = { x, y };
      timer = setTimeout(() => {
        timer = null;
        start = null;
        done = true;
        onPress();
      }, LONG_PRESS_MS);
    },
    move: (x, y) => {
      if (start && Math.hypot(x - start.x, y - start.y) > LONG_PRESS_SLOP) stop();
    },
    end: stop,
    active: () => done || timer !== null,
    consume: () => {
      const was = done;
      done = false;
      return was;
    },
  };
}
