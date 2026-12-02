/**
 * "Delete for good" with a moment to undo: the deletes wait, then go. Leaving the page meanwhile sends them at once
 * (`flush`, with keepalive), so a delete that was confirmed is never lost.
 */

export const DELETE_WAIT_MS = 6000;

export interface DeleteLater {
  /** Wait, then send these ids. Returns the token Undo takes. */
  schedule: (ids: string[]) => number;
  /** Keep them (before they were sent): true when it was still waiting. */
  undo: (token: number) => boolean;
  /** Send everything still waiting, now (leaving the page). */
  flush: () => void;
  /** Every id still waiting (hidden from the lists meanwhile). */
  waiting: () => ReadonlySet<string>;
}

export function createDeleteLater(opts: {
  send: (ids: string[], leaving: boolean) => void;
  onChange?: () => void;
  waitMs?: number;
}): DeleteLater {
  const pending = new Map<number, { ids: string[]; timer: ReturnType<typeof setTimeout> }>();
  let next = 0;
  let all: ReadonlySet<string> = new Set();
  const changed = () => {
    all = new Set([...pending.values()].flatMap((p) => p.ids));
    opts.onChange?.();
  };
  const go = (token: number, leaving: boolean) => {
    const p = pending.get(token);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(token);
    changed();
    opts.send(p.ids, leaving);
  };
  return {
    schedule: (ids) => {
      const token = ++next;
      pending.set(token, { ids: [...ids], timer: setTimeout(() => go(token, false), opts.waitMs ?? DELETE_WAIT_MS) });
      changed();
      return token;
    },
    undo: (token) => {
      const p = pending.get(token);
      if (!p) return false;
      clearTimeout(p.timer);
      pending.delete(token);
      changed();
      return true;
    },
    flush: () => {
      for (const token of [...pending.keys()]) go(token, true);
    },
    waiting: () => all,
  };
}
