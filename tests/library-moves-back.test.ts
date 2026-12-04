import { describe, expect, it } from "vitest";
import { movesBack } from "@/components/library/folders";

describe("movesBack", () => {
  it("groups the moved results by the folder each came from", () => {
    const gens = [
      { id: "a", folderId: "f1" },
      { id: "b", folderId: null },
      { id: "c", folderId: "f1" },
      { id: "d" },
    ];
    expect(movesBack(gens, "f2")).toEqual([
      { folderId: "f1", ids: ["a", "c"] },
      { folderId: null, ids: ["b", "d"] },
    ]);
  });

  it("leaves out those already in the target folder", () => {
    expect(movesBack([{ id: "a", folderId: "f1" }, { id: "b", folderId: "f2" }], "f1")).toEqual([{ folderId: "f2", ids: ["b"] }]);
    expect(movesBack([{ id: "a", folderId: null }], null)).toEqual([]);
    expect(movesBack([], "f1")).toEqual([]);
  });
});
