import { HISTORY_MAX, startHistory, type History } from "@/lib/history";

/**
 * A drawing's strokes as undo steps (lib/history.ts's undo and redo): the strokes it opened with come off one by one, a
 * new stroke is one step, and Clear is one step too, so Undo brings every cleared stroke back and Redo clears them again.
 */
export function sketchHistory<S>(initial: readonly S[] = []): History<S[]> {
  const past = initial.map((_, i) => initial.slice(0, i)).slice(-HISTORY_MAX);
  return { ...startHistory<S[]>([...initial]), past };
}

export const addStroke = <S>(h: History<S[]>, s: S): History<S[]> => ({
  past: [...h.past, h.present].slice(-HISTORY_MAX),
  present: [...h.present, s],
  future: [],
  open: false,
});

export const clearStrokes = <S>(h: History<S[]>): History<S[]> =>
  h.present.length ? { past: [...h.past, h.present].slice(-HISTORY_MAX), present: [], future: [], open: false } : h;
