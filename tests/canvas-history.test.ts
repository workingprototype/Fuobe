import { describe, expect, it } from "vitest";
import { commitEdit, mergeEdits, NO_EDIT, pageAfter, patchHistoryNode, patchPagesNode, undoDoc, withViewports, type PendingEdit, type Typed } from "@/lib/canvas-history";
import type { CanvasPage } from "@/lib/catalog/canvas-board";
import type { CanvasNode } from "@/lib/catalog/canvas";
import { change, redo, SETTLE_MS, startHistory, undo, type History } from "@/lib/history";

const node = (id: string, x = 0): CanvasNode => ({ id, type: "prompt", position: { x, y: 0 }, data: { text: id } });
const page = (id: string, nodes: CanvasNode[], viewport?: { x: number; y: number; zoom: number }): CanvasPage => ({
  id,
  name: id,
  graph: { nodes, edges: [], ...(viewport && { viewport }) },
});

describe("undoDoc", () => {
  it("leaves out each page's view, so moving the board is not a step", () => {
    const a = [page("p1", [node("a")], { x: 1, y: 2, zoom: 1 })];
    const b = [page("p1", [node("a")], { x: 50, y: 9, zoom: 0.5 })];
    let h = startHistory(undoDoc(a));
    h = change(h, undoDoc(b));
    expect(h.past).toHaveLength(0);
    expect(undoDoc(a)[0].graph).not.toHaveProperty("viewport");
  });

  it("keeps a page without a view as it is", () => {
    const p = page("p1", [node("a")]);
    expect(undoDoc([p])[0]).toBe(p);
  });

  it("makes a move one step that undo takes back and redo brings again", () => {
    let h = startHistory(undoDoc([page("p1", [node("a", 0)])]));
    h = change(h, undoDoc([page("p1", [node("a", 96)])]));
    h = undo(h);
    expect(h.present[0].graph.nodes[0].position.x).toBe(0);
    h = redo(h);
    expect(h.present[0].graph.nodes[0].position.x).toBe(96);
  });
});

describe("withViewports", () => {
  it("gives each page back the view it has now", () => {
    const target = [page("p1", [node("a")]), page("p2", [])];
    const now = [page("p1", [], { x: 5, y: 6, zoom: 2 })];
    const out = withViewports(target, now);
    expect(out[0].graph.viewport).toEqual({ x: 5, y: 6, zoom: 2 });
    expect(out[0].graph.nodes).toHaveLength(1);
    expect(out[1]).toBe(target[1]);
  });
});

describe("pageAfter", () => {
  const p1 = page("p1", [node("a")]);
  const p2 = page("p2", [node("b")]);

  it("stays on the open page when the change is on it", () => {
    expect(pageAfter("p1", [p1, p2], [page("p1", []), p2])).toBe("p1");
  });

  it("shows the page the change is on", () => {
    expect(pageAfter("p1", [p1, p2], [p1, page("p2", [])])).toBe("p2");
  });

  it("shows a page that comes back", () => {
    expect(pageAfter("p1", [p1], [p1, p2])).toBe("p2");
  });

  it("goes to the page before one that goes away", () => {
    const p3 = page("p3", []);
    expect(pageAfter("p3", [p1, p2, p3], [p1, p2])).toBe("p2");
    expect(pageAfter("p1", [p1, p2], [p2])).toBe("p2");
  });

  it("stays put when only the view differs", () => {
    expect(pageAfter("p2", [p1, { ...p2, graph: { ...p2.graph, viewport: { x: 1, y: 1, zoom: 1 } } }], [p1, p2])).toBe("p2");
  });

  it("stays on the open page when only a page name changes", () => {
    expect(pageAfter("p1", [p1, p2], [p1, { ...p2, name: "Renamed" }])).toBe("p1");
  });
});

describe("commitEdit", () => {
  const step: PendingEdit = { ...NO_EDIT, step: true };
  const quiet: PendingEdit = { ...NO_EDIT, quiet: true };
  const typing = (key: string): PendingEdit => ({ ...NO_EDIT, gesture: key });
  const doc = (...nodes: CanvasNode[]) => [page("p1", nodes)];
  const none: Typed = { key: null, at: 0 };
  /** Commits one edit after another, the clock in ms. */
  const run = (start: CanvasPage[], edits: [PendingEdit, CanvasPage[], number][]) => {
    let h: History<CanvasPage[]> = startHistory(start);
    let typed = none;
    for (const [p, d, at] of edits) ({ history: h, typed } = commitEdit(h, p, d, typed, at));
    return h;
  };
  const texts = (d: CanvasPage[]) => d[0].graph.nodes.map((n) => n.data.text);

  it("folds a quiet change into the add before it", () => {
    const added = doc(node("a"));
    const h = run(doc(), [
      [step, added, 0],
      [quiet, doc({ ...node("a"), data: { text: "a", name: "measured" } }), 10],
    ]);
    expect(h.past).toHaveLength(1);
    expect(h.present[0].graph.nodes[0].data.name).toBe("measured");
    expect(undo(h).present).toEqual(doc());
  });

  it("makes typing one step until a pause longer than SETTLE_MS", () => {
    const t = (text: string) => doc({ ...node("a"), data: { text } });
    const h = run(t(""), [
      [typing("a"), t("h"), 0],
      [typing("a"), t("hi"), 100],
      [typing("a"), t("hi there"), 100 + SETTLE_MS + 1],
    ]);
    expect(h.past.map(texts)).toEqual([[""], ["hi"]]);
    expect(texts(h.present)).toEqual(["hi there"]);
  });

  it("starts a new step when typing moves to another node", () => {
    const d = (a: string, b: string) => doc({ ...node("a"), data: { text: a } }, { ...node("b"), data: { text: b } });
    const h = run(d("", ""), [
      [typing("a"), d("x", ""), 0],
      [typing("b"), d("x", "y"), 50],
    ]);
    expect(h.past.map(texts)).toEqual([
      ["", ""],
      ["x", ""],
    ]);
  });

  it("adds no step when only the view moves", () => {
    const h = run(doc(node("a")), [[step, undoDoc([page("p1", [node("a")], { x: 9, y: 9, zoom: 2 })]), 0]]);
    expect(h.past).toHaveLength(0);
  });

  it("keeps the redo steps when a quiet change arrives while they wait", () => {
    let h = run(doc(), [[step, doc(node("a")), 0]]);
    h = undo(h);
    ({ history: h } = commitEdit(h, quiet, doc(), none, 5));
    expect(h.future).toHaveLength(1);
    expect(redo(h).present).toEqual(doc(node("a")));
  });

  it("does nothing without an edit", () => {
    const h = startHistory(doc());
    expect(commitEdit(h, NO_EDIT, doc(node("a")), none, 0).history).toBe(h);
  });

  it("merges edits in one commit: a step wins over typing and quiet", () => {
    expect(mergeEdits(quiet, typing("a"))).toEqual({ step: false, gesture: "a", quiet: true });
    expect(mergeEdits(typing("a"), step).step).toBe(true);
  });
});

describe("patchHistoryNode", () => {
  const empty = { ...node("in"), data: {} };
  const withFile = { ...node("in"), data: { url: "/f.png", name: "f.png" } };

  it("gives a file that arrives late to every step that holds the node, so undo and redo keep it", () => {
    let h = startHistory<CanvasPage[]>([page("p1", [])]);
    h = change(h, [page("p1", [empty])]);
    h = change(h, [page("p1", [empty, node("b")])]);
    h = undo(h);
    h = patchHistoryNode(h, "in", { url: "/f.png", name: "f.png" }, (d) => !d.url);
    expect(h.present[0].graph.nodes[0].data.url).toBe("/f.png");
    expect(h.future[0][0].graph.nodes[0].data.url).toBe("/f.png");
    expect(h.past[0][0].graph.nodes).toHaveLength(0);
  });

  it("brings back an added node with its file after an undo taken before the upload ended", () => {
    let h = startHistory<CanvasPage[]>([page("p1", [])]);
    h = change(h, [page("p1", [empty])]);
    h = undo(h);
    h = patchHistoryNode(h, "in", { url: "/f.png", name: "f.png" }, (d) => !d.url);
    expect(redo(h).present[0].graph.nodes[0].data).toEqual({ url: "/f.png", name: "f.png" });
  });

  it("leaves a step where the node already holds another file", () => {
    const other = { ...node("in"), data: { url: "/old.png" } };
    let h = startHistory<CanvasPage[]>([page("p1", [other])]);
    h = change(h, [page("p1", [empty])]);
    h = patchHistoryNode(h, "in", withFile.data, (d) => !d.url);
    expect(h.past[0][0].graph.nodes[0].data.url).toBe("/old.png");
    expect(h.present[0].graph.nodes[0].data.url).toBe("/f.png");
  });

  it("is the same history when no step holds the node", () => {
    const h = startHistory<CanvasPage[]>([page("p1", [node("a")])]);
    expect(patchHistoryNode(h, "gone", { url: "/x" })).toBe(h);
  });
});

describe("patchPagesNode", () => {
  it("patches the node on whichever page holds it", () => {
    const pages = [page("p1", [node("a")]), page("p2", [node("b")])];
    const out = patchPagesNode(pages, "b", { dubId: "d1" });
    expect(out[0]).toBe(pages[0]);
    expect(out[1].graph.nodes[0].data.dubId).toBe("d1");
    expect(patchPagesNode(pages, "zz", { dubId: "d1" })).toBe(pages);
  });
});
