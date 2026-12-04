import { describe, expect, it } from "vitest";
import { keptText } from "@/lib/kept-draft";
import { MAX_FRAMES } from "@/lib/catalog/storyboard";
import { insertAt, parseStoryboardDraft, removeAt } from "@/lib/storyboard-draft";
import { categoriesFor } from "@/lib/influencer";
import { parseInfluencerDraft } from "@/lib/influencer-draft";

describe("keptText", () => {
  it("caps strings and drops anything else", () => {
    expect(keptText("abcdef", 3)).toBe("abc");
    expect(keptText(42, 3)).toBe("");
    expect(keptText(null, 3)).toBe("");
  });
});

describe("parseStoryboardDraft", () => {
  it("reads a good draft back", () => {
    const d = { mode: "manual", story: "", count: 5, scenes: ["a", "b"], style: "35mm", aspect: "9:16" };
    expect(parseStoryboardDraft(d)).toEqual(d);
  });
  it("is null for junk or a draft with nothing typed", () => {
    expect(parseStoryboardDraft(null)).toBeNull();
    expect(parseStoryboardDraft("story")).toBeNull();
    expect(parseStoryboardDraft([1, 2])).toBeNull();
    expect(parseStoryboardDraft({ mode: "auto", story: "  ", scenes: ["", " "], style: "" })).toBeNull();
  });
  it("caps the frames and their words, and falls back on unknown settings", () => {
    const d = parseStoryboardDraft({ mode: "weird", story: "x".repeat(9000), count: 99, scenes: Array(20).fill(7), aspect: "5:1" })!;
    expect(d.mode).toBe("auto");
    expect(d.story).toHaveLength(4000);
    expect(d.count).toBe(MAX_FRAMES);
    expect(d.scenes).toHaveLength(MAX_FRAMES);
    expect(d.scenes.every((s) => s === "")).toBe(true);
    expect(d.aspect).toBe("16:9");
    expect(parseStoryboardDraft({ story: "a sea", count: -3 })!.count).toBe(2);
    expect(parseStoryboardDraft({ story: "a sea", count: "4" })!.count).toBe(4);
    expect(parseStoryboardDraft({ story: "a sea", scenes: [] })!.scenes).toEqual(["", "", ""]);
  });
});

describe("parseInfluencerDraft", () => {
  const cat = categoriesFor("normal")[0];
  const opt = cat.options[0].id;
  it("reads a build back with its uploaded files only", () => {
    const d = parseInfluencerDraft({
      state: { tier: "normal", picks: { [cat.id]: [opt] }, locked: [] },
      direction: "a ceramicist",
      start: "face",
      active: cat.id,
      photo: "/api/files/a.png",
      clothing: ["/api/files/b.png", "blob:http://x/1", "data:image/png;base64,AA", "//evil.example/c.png", "https://cdn.example/d.png"],
    })!;
    expect(d.state.picks[cat.id]).toEqual([opt]);
    expect(d.start).toBe("face");
    expect(d.active).toBe(cat.id);
    expect(d.photo).toBe("/api/files/a.png");
    expect(d.clothing).toEqual(["/api/files/b.png", "https://cdn.example/d.png"]);
  });
  it("is null for junk, an unknown type or a build with nothing chosen", () => {
    expect(parseInfluencerDraft(null)).toBeNull();
    expect(parseInfluencerDraft("x")).toBeNull();
    expect(parseInfluencerDraft({ state: { tier: "dragon-lord", picks: { [cat.id]: [opt] } }, direction: "hi" })).toBeNull();
    expect(parseInfluencerDraft({ state: { tier: "normal", picks: {}, locked: [] }, direction: " ", start: "scratch" })).toBeNull();
  });
  it("drops picks the type doesn't show and a closed category", () => {
    const d = parseInfluencerDraft({ state: { tier: "normal", picks: { [cat.id]: ["no-such-option"], nope: ["x"] } }, direction: "hi", start: "moon", active: "nope", photo: "blob:x" })!;
    expect(d.state.picks).toEqual({});
    expect(d.start).toBe("scratch");
    expect(d.active).toBe("tier");
    expect(d.photo).toBeNull();
  });
});

describe("storyboard frames: removeAt / insertAt", () => {
  it("removes a frame and keeps the last one", () => {
    expect(removeAt(["a", "b", "c"], 1)).toEqual(["a", "c"]);
    expect(removeAt(["a"], 0)).toEqual(["a"]);
    expect(removeAt(["a", "b"], 5)).toEqual(["a", "b"]);
  });
  it("puts a frame back where it was, or at the end", () => {
    expect(insertAt(["a", "c"], 1, "b")).toEqual(["a", "b", "c"]);
    expect(insertAt(["a"], 4, "b")).toEqual(["a", "b"]);
    expect(insertAt([], 0, "a")).toEqual(["a"]);
  });
  it("makes room in a full list from an empty frame, else gives up", () => {
    expect(insertAt(["a", "", "c"], 0, "z", 3)).toEqual(["z", "a", "c"]);
    expect(insertAt(["a", "b", "c"], 0, "z", 3)).toBeNull();
  });
});
