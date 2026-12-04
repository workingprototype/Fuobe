import { describe, expect, it } from "vitest";
import { deleteLabel, leftIds } from "@/components/cinema/cinema-feed";
import type { CinemaGeneration } from "@/components/cinema/hooks";

const take = (over: Partial<CinemaGeneration> = {}) => ({ id: "g1", feature: "cinema-shot", outputs: [{ url: "/a.png", kind: "image" }], ...over }) as unknown as CinemaGeneration;

describe("cinema delete for good", () => {
  it("names a question that follows for an account, and the Trash for the owner", () => {
    expect(deleteLabel(take(), true)).toBe("Delete take for good…");
    expect(deleteLabel(take())).toBe("Move take to Trash");
    const grid = take({ feature: "cinema-grid", outputs: [{ url: "/s.png", kind: "image" }, { url: "/1.png", kind: "image" }, { url: "/2.png", kind: "image" }] as CinemaGeneration["outputs"] });
    expect(deleteLabel(grid, true)).toBe("Delete grid for good (sheet + 2 tiles)…");
    expect(deleteLabel(grid)).toBe("Move grid to Trash (sheet + 2 tiles)");
  });

  it("finds the deletes that were sent or kept", () => {
    expect(leftIds(new Set(["a", "b", "c"]), new Set(["b"]))).toEqual(["a", "c"]);
    expect(leftIds(new Set(), new Set(["a"]))).toEqual([]);
    expect(leftIds(new Set(["a"]), new Set(["a"]))).toEqual([]);
  });
});
