import { describe, expect, it } from "vitest";
import { fieldsChanged, leaveStep } from "@/lib/leave-guard";
import { likeIn, putBackAt, renameTo } from "@/lib/faceless-view";
import { browseAt, browsePosition } from "@/lib/browse-list";

describe("leaveStep", () => {
  it("closes an unchanged form however it is asked", () => {
    expect(leaveStep(false, "outside")).toBe("close");
    expect(leaveStep(false, "close")).toBe("close");
  });
  it("keeps a changed form on a tap outside, and asks on Esc, X or Cancel", () => {
    expect(leaveStep(true, "outside")).toBe("stay");
    expect(leaveStep(true, "close")).toBe("ask");
  });
});

describe("fieldsChanged", () => {
  it("compares every field, nested ones too", () => {
    expect(fieldsChanged({ a: "x", b: [1] }, { a: "x", b: [1] })).toBe(false);
    expect(fieldsChanged({ a: "x", b: [1] }, { a: "y", b: [1] })).toBe(true);
    expect(fieldsChanged({ v: { id: "a" } }, { v: { id: "b" } })).toBe(true);
  });
  it("takes a field left out as empty", () => {
    expect(fieldsChanged({ a: "x", voice: undefined } as Record<string, unknown>, { a: "x" })).toBe(false);
    expect(fieldsChanged({ a: "x", voice: null } as Record<string, unknown>, { a: "x" })).toBe(false);
  });
});

describe("renameTo", () => {
  it("saves trimmed, changed words only", () => {
    expect(renameTo("  New name ", "Old")).toBe("New name");
    expect(renameTo("   ", "Old")).toBeNull();
    expect(renameTo("", "Old")).toBeNull();
    expect(renameTo(" Old ", "Old")).toBeNull();
  });
});

describe("likeIn", () => {
  const card = (id: string, favorite = false) => ({ id, favorite, title: id });
  it("changes the Like in a list of cards, a channel and an episode view", () => {
    expect(likeIn([card("a"), card("b")], "b", true)).toEqual([card("a"), card("b", true)]);
    const channel = { channel: { id: "c" }, episodes: [card("a"), card("b")] };
    expect(likeIn(channel, "a", true)).toEqual({ channel: { id: "c" }, episodes: [card("a", true), card("b")] });
    const view = { episode: card("e"), steps: [] };
    expect(likeIn(view, "e", true)).toEqual({ episode: card("e", true), steps: [] });
  });
  it("gives back the same answer when there is nothing to change", () => {
    const list = [card("a", true)];
    expect(likeIn(list, "a", true)).toBe(list);
    expect(likeIn(list, "zz", false)).toBe(list);
    const view = { episode: card("e") };
    expect(likeIn(view, "x", true)).toBe(view);
    expect(likeIn(undefined, "a", true)).toBeUndefined();
    expect(likeIn("text", "a", true)).toBe("text");
  });
});

describe("browseAt", () => {
  it("finds the item in the first list that holds it, with its neighbours", () => {
    const lists = [["p1", "p2", "p3"], ["c1", "c2"]];
    expect(browseAt(lists, "p2")).toMatchObject({ at: 1, prev: "p1", next: "p3" });
    expect(browseAt(lists, "c1")).toMatchObject({ at: 0, prev: null, next: "c2" });
    expect(browseAt(lists, "c2")).toMatchObject({ at: 1, prev: "c1", next: null });
    expect(browseAt(lists, "music")).toBeNull();
  });
  it("says where it sits only when there is more than one", () => {
    expect(browsePosition(browseAt([["a", "b", "c"]], "b"))).toEqual({ at: 2, of: 3 });
    expect(browsePosition(browseAt([["a"]], "a"))).toBeUndefined();
    expect(browsePosition(null)).toBeUndefined();
  });
});

describe("putBackAt", () => {
  it("puts a removed item back where it was", () => {
    expect(putBackAt(["a", "c"], 1, "b", 3)).toEqual(["a", "b", "c"]);
    expect(putBackAt(["b", "c"], 0, "a", 3)).toEqual(["a", "b", "c"]);
  });
  it("goes at the end when the list got shorter, and nowhere when it is full", () => {
    expect(putBackAt(["a"], 2, "c", 3)).toEqual(["a", "c"]);
    expect(putBackAt(["a", "b", "x"], 1, "c", 3)).toBeNull();
  });
});
