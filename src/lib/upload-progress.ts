/**
 * Uploads in flight from a slot or a drop box (fileToSlot), by their preview's address: how far each has gone, Cancel,
 * and Try again once one fails. Boxes read it to show the percentage; the page asks before it closes while one runs.
 */

export interface UploadState {
  /** Whole percent sent, 0–100. */
  percent: number;
  /** Set once it failed (its preview stays, with Try again): what went wrong. */
  failed?: string;
  /** Stops it (or drops a failed one) and leaves the box empty. */
  cancel: () => void;
  /** Stops it and says nothing back: a new file takes its place in the box. */
  stop?: () => void;
  /** The same file again (a failed one). */
  retry?: () => void;
}

/** Whole percent from a fraction (0–1); never 100 until the server has the file. */
export const percentOf = (p: number): number => (Number.isFinite(p) ? Math.min(99, Math.max(0, Math.floor(p * 100))) : 0);

/** A failed upload the same file may pass on a second try: the connection dropped, the server was busy or failed. */
export const worthRetrying = (status: number | undefined): boolean => !status || status >= 500 || status === 408 || status === 429;

export function createUploadStore() {
  const map = new Map<string, UploadState>();
  /** How many boxes show each upload. */
  const shown = new Map<string, number>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    get: (key: string | undefined): UploadState | undefined => (key ? map.get(key) : undefined),
    set(key: string, s: UploadState) {
      map.set(key, s);
      emit();
    },
    /** A new percent: only told when the whole number changes. */
    progress(key: string, p: number) {
      const s = map.get(key);
      const percent = percentOf(p);
      if (!s || s.failed || s.percent === percent) return;
      map.set(key, { ...s, percent });
      emit();
    },
    delete(key: string) {
      if (map.delete(key)) emit();
    },
    /** A box shows this upload (its percent, and Try again once it fails) until the returned function is called. */
    show(key: string): () => void {
      shown.set(key, (shown.get(key) ?? 0) + 1);
      return () => {
        const n = (shown.get(key) ?? 1) - 1;
        if (n > 0) shown.set(key, n);
        else shown.delete(key);
      };
    },
    /** True when a box shows this upload, so a failed one can wait there with Try again. */
    shown: (key: string): boolean => (shown.get(key) ?? 0) > 0,
    /** True while any upload is on its way (a failed one waits for the person, so it doesn't count). */
    busy: (): boolean => [...map.values()].some((s) => !s.failed),
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

export type UploadStore = ReturnType<typeof createUploadStore>;

/** The page's uploads. */
export const uploads = createUploadStore();
