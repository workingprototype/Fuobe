/** Paging state for lists rendered a page at a time (components/use-progressive.ts). Pure. */
export interface ProgressiveState {
  /** The filter/search the count belongs to: a new one starts from the first page again. */
  key: string;
  shown: number;
}

export const progressiveStart = (key: string, first: number): ProgressiveState => ({ key, shown: first });

/** The same state while the filter is unchanged; the first page again once it changes. */
export const syncProgressive = (state: ProgressiveState, key: string, first: number): ProgressiveState =>
  state.key === key ? state : progressiveStart(key, first);

/** How many items show after one more page. */
export const pageAfter = (shown: number, page: number) => shown + Math.max(1, page);

/** A remembered count read back (sessionStorage), when it is one: the same filter's, and more than the first page, with where the page was scrolled (y). */
export function restoredProgressive(raw: string | null, key: string, first: number): (ProgressiveState & { y?: number }) | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<ProgressiveState & { y: number }>;
    if (!s || s.key !== key || typeof s.shown !== "number" || !Number.isFinite(s.shown) || s.shown <= first) return null;
    return { key, shown: Math.floor(s.shown), ...(typeof s.y === "number" && Number.isFinite(s.y) && s.y > 0 && { y: s.y }) };
  } catch {
    return null;
  }
}
