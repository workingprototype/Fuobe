/**
 * Undo and redo for a canvas (src/lib/history.ts holds the steps): the document is every page as saved, without where
 * each board is scrolled to, since moving the view is not an edit.
 */

import type { CanvasPage } from "@/lib/catalog/canvas-board";
import { stableJson } from "@/lib/motion/recipe";

/** The pages as undo keeps them: each page's graph without its viewport. */
export function undoDoc(pages: readonly CanvasPage[]): CanvasPage[] {
  return pages.map((p) => {
    if (!p.graph.viewport) return p;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { viewport, ...graph } = p.graph;
    return { ...p, graph };
  });
}

/** A document from history put back: each page that is still there keeps the view it has now. */
export function withViewports(target: readonly CanvasPage[], now: readonly CanvasPage[]): CanvasPage[] {
  const views = new Map(now.map((p) => [p.id, p.graph.viewport]));
  return target.map((p) => {
    const viewport = views.get(p.id);
    return viewport ? { ...p, graph: { ...p.graph, viewport } } : p;
  });
}

const sameBoard = (a: CanvasPage, b: CanvasPage) => stableJson(undoDoc([a])[0].graph) === stableJson(undoDoc([b])[0].graph);

/** The first page whose board an undo or redo changes (or brings back). */
function firstChanged(now: readonly CanvasPage[], target: readonly CanvasPage[]): string | undefined {
  const before = new Map(now.map((p) => [p.id, p]));
  return target.find((p) => {
    const was = before.get(p.id);
    return !was || !sameBoard(was, p);
  })?.id;
}

/**
 * The page to show after an undo or redo, so the change can be seen: the open page when the change is on it, else the
 * page it changed, else the open page; when the open page goes, the page before it.
 */
export function pageAfter(open: string, now: readonly CanvasPage[], target: readonly CanvasPage[]): string {
  if (!target.length) return open;
  const stays = target.find((p) => p.id === open);
  const was = now.find((p) => p.id === open);
  if (stays && was && !sameBoard(was, stays)) return open;
  const changed = firstChanged(now, target);
  if (changed) return changed;
  if (stays) return open;
  const at = now.findIndex((p) => p.id === open);
  return target[Math.min(Math.max(0, at - 1), target.length - 1)].id;
}
