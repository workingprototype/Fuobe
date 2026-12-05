import { describe, expect, it } from "vitest";
import { clearedBack } from "@/lib/cleared-list";

const ref = (id: string, uploading = false) => ({ id, ref: uploading ? "" : `/api/files/${id}.png`, uploading });

describe("clearedBack", () => {
  it("brings the cleared items back in their order", () => {
    const before = [ref("d"), ref("a"), ref("b"), ref("c")];
    expect(clearedBack(before, [], 40).map((x) => x.id)).toEqual(["d", "a", "b", "c"]);
  });

  it("keeps what was added since, after them, within the limit", () => {
    const before = [ref("a"), ref("b")];
    expect(clearedBack(before, [ref("x")], 40).map((x) => x.id)).toEqual(["a", "b", "x"]);
    expect(clearedBack(before, [ref("x"), ref("y")], 3).map((x) => x.id)).toEqual(["a", "b", "x"]);
  });

  it("leaves out an item that was still uploading", () => {
    expect(clearedBack([ref("a"), ref("b", true)], [], 40).map((x) => x.id)).toEqual(["a"]);
  });

  it("never doubles an item that is in both", () => {
    expect(clearedBack([ref("a")], [ref("a")], 40).map((x) => x.id)).toEqual(["a"]);
  });
});
