import { describe, expect, it } from "vitest";
import { pageAfter, undoDoc, withViewports } from "@/lib/canvas-history";
import type { CanvasPage } from "@/lib/catalog/canvas-board";
import type { CanvasNode } from "@/lib/catalog/canvas";
import { change, redo, startHistory, undo } from "@/lib/history";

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
