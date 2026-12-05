import { describe, expect, it } from "vitest";
import { canRedo, canUndo, redo, undo } from "@/lib/history";
import { addStroke, clearStrokes, sketchHistory } from "@/lib/sketch-history";

describe("sketch history", () => {
  it("adds each stroke as its own step", () => {
    let h = sketchHistory<string>();
    expect(canUndo(h)).toBe(false);
    h = addStroke(addStroke(addStroke(h, "a"), "b"), "c");
    expect(h.present).toEqual(["a", "b", "c"]);
    h = undo(h);
    expect(h.present).toEqual(["a", "b"]);
    expect(canRedo(h)).toBe(true);
    h = redo(h);
    expect(h.present).toEqual(["a", "b", "c"]);
  });

  it("brings every cleared stroke back with one Undo, and Redo clears them again", () => {
    let h = addStroke(addStroke(addStroke(sketchHistory<string>(), "a"), "b"), "c");
    h = clearStrokes(h);
    expect(h.present).toEqual([]);
    h = undo(h);
    expect(h.present).toEqual(["a", "b", "c"]);
    h = undo(h);
    expect(h.present).toEqual(["a", "b"]);
    h = redo(redo(h));
    expect(h.present).toEqual([]);
  });

  it("adds no step when there is nothing to clear", () => {
    const h = sketchHistory<string>();
    expect(clearStrokes(h)).toBe(h);
  });

  it("lets the strokes a drawing opened with come off one by one", () => {
    let h = sketchHistory(["a", "b"]);
    expect(h.present).toEqual(["a", "b"]);
    h = undo(h);
    expect(h.present).toEqual(["a"]);
    h = undo(h);
    expect(h.present).toEqual([]);
    expect(canUndo(h)).toBe(false);
  });

  it("drops the redo steps once a new stroke is drawn", () => {
    let h = undo(addStroke(addStroke(sketchHistory<string>(), "a"), "b"));
    h = addStroke(h, "c");
    expect(h.present).toEqual(["a", "c"]);
    expect(canRedo(h)).toBe(false);
  });
});
