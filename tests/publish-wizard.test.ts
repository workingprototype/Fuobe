import { describe, expect, it } from "vitest";
import { focusAfterLeave, focusAfterMove, publishChanged, PUBLISH_START, putBack, type PublishDraft } from "@/lib/publish-wizard";

// The Publish wizard keeps its work from a stray tap, puts a left-out piece back where it was, and keeps the focus on a
// button after a move or a leave-out.

describe("publishChanged", () => {
  const start = ["a", "b", "c"];
  const fresh: PublishDraft = { title: "", description: "", tags: "", order: start, start, cover: null, ...PUBLISH_START };

  it("is false as the wizard opens", () => {
    expect(publishChanged(fresh)).toBe(false);
    expect(publishChanged({ ...fresh, title: "   " })).toBe(false);
  });

  it("is true once words are typed", () => {
    expect(publishChanged({ ...fresh, title: "Night city" })).toBe(true);
    expect(publishChanged({ ...fresh, description: "How I made it" })).toBe(true);
    expect(publishChanged({ ...fresh, tags: "neon" })).toBe(true);
  });

  it("is true once the order or the set changes", () => {
    expect(publishChanged({ ...fresh, order: ["b", "a", "c"] })).toBe(true);
    expect(publishChanged({ ...fresh, order: ["a", "c"] })).toBe(true);
  });

  it("is true once a cover, a layout, prompts or an end is picked", () => {
    expect(publishChanged({ ...fresh, cover: { generationId: "b", index: 0 } })).toBe(true);
    expect(publishChanged({ ...fresh, layout: "series" })).toBe(true);
    expect(publishChanged({ ...fresh, showPrompts: true })).toBe(true);
    expect(publishChanged({ ...fresh, days: 7 })).toBe(true);
  });
});

describe("putBack", () => {
  it("puts a piece back at the place it had", () => {
    expect(putBack(["a", "c", "d"], "b", 1)).toEqual(["a", "b", "c", "d"]);
    expect(putBack(["b", "c"], "a", 0)).toEqual(["a", "b", "c"]);
  });

  it("puts it last when the list is shorter now", () => {
    expect(putBack(["a"], "d", 3)).toEqual(["a", "d"]);
    expect(putBack([], "a", 2)).toEqual(["a"]);
  });

  it("leaves the list it was given alone", () => {
    const list = ["a", "c"];
    putBack(list, "b", 1);
    expect(list).toEqual(["a", "c"]);
  });
});

describe("focusAfterMove", () => {
  it("keeps the pressed arrow while the row can go further that way", () => {
    expect(focusAfterMove(1, 4, "up")).toBe("up");
    expect(focusAfterMove(2, 4, "down")).toBe("down");
  });

  it("moves to the other arrow once the row reaches the top or the bottom", () => {
    expect(focusAfterMove(0, 4, "up")).toBe("down");
    expect(focusAfterMove(3, 4, "down")).toBe("up");
  });

  it("has no arrow to keep in a list of one", () => {
    expect(focusAfterMove(0, 1, "up")).toBeNull();
  });
});

describe("focusAfterLeave", () => {
  it("goes to the row now in its place, else the one above", () => {
    expect(focusAfterLeave(1, 3)).toBe(1);
    expect(focusAfterLeave(3, 3)).toBe(2);
    expect(focusAfterLeave(0, 0)).toBeNull();
  });
});
