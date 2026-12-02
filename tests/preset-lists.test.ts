import { describe, expect, it } from "vitest";
import { galleryFrom, galleryQuery, gridStep, pickIn, pushRecentPreset, RECENT_MAX, toggleFavourite } from "@/lib/preset-lists";
import { restoredProgressive } from "@/lib/progressive";

describe("favourite presets", () => {
  it("adds newest first and removes on a second press", () => {
    expect(toggleFavourite([], "a")).toEqual(["a"]);
    expect(toggleFavourite(["a"], "b")).toEqual(["b", "a"]);
    expect(toggleFavourite(["b", "a"], "a")).toEqual(["b"]);
  });
});

describe("recently used presets", () => {
  it("puts the last one first, once, and keeps at most the cap", () => {
    expect(pushRecentPreset(["a", "b"], "b")).toEqual(["b", "a"]);
    const many = Array.from({ length: RECENT_MAX }, (_, i) => `p${i}`);
    const next = pushRecentPreset(many, "new");
    expect(next).toHaveLength(RECENT_MAX);
    expect(next[0]).toBe("new");
    expect(next).not.toContain(`p${RECENT_MAX - 1}`);
  });

  it("picks the gallery's own items in the list's order, leaving unknown ids out", () => {
    const items = [{ id: "x" }, { id: "y" }, { id: "z" }];
    expect(pickIn(["z", "gone", "x"], items)).toEqual([{ id: "z" }, { id: "x" }]);
    expect(pickIn([], items)).toEqual([]);
  });
});

describe("gallery address", () => {
  it("reads the category and the search", () => {
    expect(galleryFrom("?category=Orbit&q=slow+zoom")).toEqual({ category: "Orbit", q: "slow zoom" });
    expect(galleryFrom("")).toEqual({ category: null, q: "" });
  });

  it("writes the view, leaving All and an empty search out and other parameters in", () => {
    expect(galleryQuery("", "Orbit", "")).toBe("?category=Orbit");
    expect(galleryQuery("?category=Orbit", "All", "")).toBe("");
    expect(galleryQuery("?ref=home", "Favourites", " zoom ")).toBe("?ref=home&category=Favourites&q=zoom");
    expect(galleryQuery("?q=old&category=X", "All", "  ")).toBe("");
  });
});

describe("arrow keys in a card grid", () => {
  it("moves by one across and by a row up and down, staying put at the edges", () => {
    expect(gridStep(0, "ArrowRight", 10, 4)).toBe(1);
    expect(gridStep(1, "ArrowLeft", 10, 4)).toBe(0);
    expect(gridStep(0, "ArrowLeft", 10, 4)).toBe(0);
    expect(gridStep(1, "ArrowDown", 10, 4)).toBe(5);
    expect(gridStep(7, "ArrowDown", 10, 4)).toBe(7);
    expect(gridStep(5, "ArrowUp", 10, 4)).toBe(1);
    expect(gridStep(5, "End", 10, 4)).toBe(9);
    expect(gridStep(5, "Home", 10, 4)).toBe(0);
    expect(gridStep(5, "Enter", 10, 4)).toBe(5);
  });
});

describe("a kept Show more count", () => {
  it("comes back only for the same filter and when it is past the first page", () => {
    const raw = JSON.stringify({ key: "Orbit||all", shown: 110 });
    expect(restoredProgressive(raw, "Orbit||all", 30)).toEqual({ key: "Orbit||all", shown: 110 });
    expect(restoredProgressive(raw, "All||all", 30)).toBeNull();
    expect(restoredProgressive(JSON.stringify({ key: "k", shown: 30 }), "k", 30)).toBeNull();
    expect(restoredProgressive("not json", "k", 30)).toBeNull();
    expect(restoredProgressive(null, "k", 30)).toBeNull();
  });
});
