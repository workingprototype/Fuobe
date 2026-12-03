/**
 * "Delete for good" with a moment to undo: the deletes wait, then go. Leaving the page meanwhile sends them at once
 * (`flush`, with keepalive), so a delete that was confirmed is never lost.
 */

export const DELETE_WAIT_MS = 6000;

/** This browser's tabs hear on it that they should send their waiting deletes now (signing out). */
export const DELETES_CHANNEL = "fuobe-deletes";

export interface DeleteLater {
  /** Wait, then send these ids. Returns the token Undo takes. */
  schedule: (ids: string[]) => number;
  /** Keep them (before they were sent): true when it was still waiting. */
  undo: (token: number) => boolean;
  /** Send these now, before the wait is over: true when they were still waiting. */
  now: (token: number) => boolean;
  /** Whether this token is still waiting. */
  has: (token: number) => boolean;
  /** Send everything still waiting, now (leaving the page); settles once every send has. */
  flush: () => Promise<void>;
  /** Every id still waiting (hidden from the lists meanwhile). */
  waiting: () => ReadonlySet<string>;
}

/** Every wait list with something waiting, on this page. */
const live = new Set<DeleteLater>();

/** Send every delete still waiting on this page, and settle once they have answered (before signing out). */
export async function flushWaitingDeletes(): Promise<void> {
  await Promise.all([...live].map((q) => q.flush()));
}

/**
 * Before the session ends (signing out): this tab's waiting deletes are sent and answered, and the other tabs are told
 * to send theirs while the session still holds.
 */
export async function sendDeletesBeforeSignOut(): Promise<void> {
  try {
    const c = new BroadcastChannel(DELETES_CHANNEL);
    c.postMessage("flush");
    c.close();
  } catch {}
  await flushWaitingDeletes();
  // A moment for the other tabs to start theirs.
  await new Promise((r) => setTimeout(r, 50));
}

export function createDeleteLater(opts: {
  send: (ids: string[], leaving: boolean) => unknown;
  onChange?: () => void;
  waitMs?: number;
}): DeleteLater {
  const pending = new Map<number, { ids: string[]; timer: ReturnType<typeof setTimeout> }>();
  let next = 0;
  let all: ReadonlySet<string> = new Set();
  const changed = () => {
    all = new Set([...pending.values()].flatMap((p) => p.ids));
    if (pending.size) live.add(q);
    else live.delete(q);
    opts.onChange?.();
  };
  const take = (token: number) => {
    const p = pending.get(token);
    if (!p) return null;
    clearTimeout(p.timer);
    pending.delete(token);
    changed();
    return p;
  };
  const go = (token: number, leaving: boolean): { sent: unknown } | null => {
    const p = take(token);
    return p && { sent: opts.send(p.ids, leaving) };
  };
  const q: DeleteLater = {
    schedule: (ids) => {
      const token = ++next;
      pending.set(token, { ids: [...ids], timer: setTimeout(() => go(token, false), opts.waitMs ?? DELETE_WAIT_MS) });
      changed();
      return token;
    },
    undo: (token) => !!take(token),
    now: (token) => !!go(token, false),
    has: (token) => pending.has(token),
    flush: async () => {
      const sent = [...pending.keys()].map((token) => go(token, true)?.sent);
      await Promise.allSettled(sent);
    },
    waiting: () => all,
  };
  return q;
}
