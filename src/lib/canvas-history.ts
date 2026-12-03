/**
 * Undo and redo for a canvas (src/lib/history.ts holds the steps): the document is every page as saved, without where
 * each board is scrolled to, since moving the view is not an edit.
 */

import type { CanvasNodeData } from "@/lib/catalog/canvas";
import type { CanvasPage } from "@/lib/catalog/canvas-board";
import { change, settle, SETTLE_MS, type History } from "@/lib/history";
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

/**
 * One node's data patched on every page that holds it (only where `where` holds for its data). The same array back
 * when nothing changes.
 */
export function patchPagesNode(pages: CanvasPage[], nodeId: string, patch: Partial<CanvasNodeData>, where?: (d: CanvasNodeData) => boolean): CanvasPage[] {
  const hit = (n: { id: string; data: CanvasNodeData }) => n.id === nodeId && (!where || where(n.data));
  let changed = false;
  const out = pages.map((p) => {
    if (!p.graph.nodes.some(hit)) return p;
    changed = true;
    return { ...p, graph: { ...p.graph, nodes: p.graph.nodes.map((n) => (hit(n) ? { ...n, data: { ...n.data, ...patch } } : n)) } };
  });
  return changed ? out : pages;
}

/**
 * Something that arrives after the step that asked for it (an upload's file, a job's id): written into every step
 * that holds the node, so undo and redo keep it whenever it came.
 */
export function patchHistoryNode(h: History<CanvasPage[]>, nodeId: string, patch: Partial<CanvasNodeData>, where?: (d: CanvasNodeData) => boolean): History<CanvasPage[]> {
  const f = (doc: CanvasPage[]) => patchPagesNode(doc, nodeId, patch, where);
  const present = f(h.present);
  const past = h.past.map(f);
  const future = h.future.map(f);
  const same = present === h.present && past.every((d, i) => d === h.past[i]) && future.every((d, i) => d === h.future[i]);
  return same ? h : { ...h, past, present, future };
}

/**
 * What the edits in one commit were: a step of their own, typing in one field (`gesture`: the field's key; a pause or
 * another field starts a new step), or a change nobody made (`quiet`), which folds into the step it follows.
 */
export interface PendingEdit {
  step: boolean;
  gesture: string | null;
  quiet: boolean;
}

export const NO_EDIT: PendingEdit = { step: false, gesture: null, quiet: false };

/** Edits that land in one commit: a step wins over typing, typing over a quiet change. */
export const mergeEdits = (a: PendingEdit, b: PendingEdit): PendingEdit => ({ step: a.step || b.step, gesture: b.gesture ?? a.gesture, quiet: a.quiet || b.quiet });

/** The field typed in last, and when. */
export interface Typed {
  key: string | null;
  at: number;
}

/** The history after a commit's edits; `doc` is the document as it is now (undoDoc). */
export function commitEdit(h: History<CanvasPage[]>, p: PendingEdit, doc: CanvasPage[], typed: Typed, now: number): { history: History<CanvasPage[]>; typed: Typed } {
  if (p.step) return { history: change(settle(h), doc), typed };
  if (p.gesture) {
    const fresh = typed.key !== p.gesture || now - typed.at > SETTLE_MS;
    return { history: change(fresh ? settle(h) : h, doc, { gesture: true }), typed: { key: p.gesture, at: now } };
  }
  if (p.quiet) return { history: { ...h, present: doc }, typed };
  return { history: h, typed };
}
