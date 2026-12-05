/** The Publish wizard's rules (src/components/share/publish-wizard.tsx). Pure, so they're testable. */

export interface PublishDraft {
  title: string;
  description: string;
  tags: string;
  /** The pieces' ids in the page's order, and as the wizard opened with them. */
  order: readonly string[];
  start: readonly string[];
  cover: unknown;
  layout: string;
  showPrompts: boolean;
  days: number | null;
}

/** As the wizard opens: no words, the selection's order, no cover picked, a Feature page with prompts hidden, no end. */
export const PUBLISH_START = { layout: "feature", showPrompts: false, days: null } as const;

/** Whether the wizard holds something a stray tap outside would lose: words typed, a new order or set, a pick made. */
export function publishChanged(d: PublishDraft): boolean {
  return (
    !!d.title.trim() ||
    !!d.description.trim() ||
    !!d.tags.trim() ||
    d.order.length !== d.start.length ||
    d.order.some((id, i) => id !== d.start[i]) ||
    d.cover != null ||
    d.layout !== PUBLISH_START.layout ||
    d.showPrompts !== PUBLISH_START.showPrompts ||
    d.days !== PUBLISH_START.days
  );
}

/** A left-out piece back where it was, or last when the list is shorter now. */
export function putBack<T>(list: readonly T[], item: T, index: number): T[] {
  const at = Math.max(0, Math.min(index, list.length));
  return [...list.slice(0, at), item, ...list.slice(at)];
}

/** After a move to `to`, the arrow that keeps the focus: the one pressed, or the other once the row is at that end. */
export function focusAfterMove(to: number, length: number, dir: "up" | "down"): "up" | "down" | null {
  if (length < 2) return null;
  if (dir === "up" && to <= 0) return "down";
  if (dir === "down" && to >= length - 1) return "up";
  return dir;
}

/** After leaving out row `index`, the row whose Leave out takes the focus: the one now in its place, else the one above. */
export function focusAfterLeave(index: number, length: number): number | null {
  return length ? Math.min(index, length - 1) : null;
}
