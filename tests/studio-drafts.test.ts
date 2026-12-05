import { describe, expect, it } from "vitest";
import { keptSaves, keptText } from "@/lib/kept-draft";
import { MAX_FRAMES } from "@/lib/catalog/storyboard";
import { insertAt, parseStoryboardDraft, removeAt } from "@/lib/storyboard-draft";
import { categoriesFor } from "@/lib/influencer";
import { parseInfluencerDraft } from "@/lib/influencer-draft";
import { parseCharacterSheetDraft, sameCast } from "@/lib/character-sheet-draft";
import { hookDoneLine } from "@/lib/av/virality";
import { FASHION, FASHION_START, fashionReducer, type CastAnswers, type CastFieldData } from "@/lib/catalog/packs";

describe("keptText", () => {
  it("caps strings and drops anything else", () => {
    expect(keptText("abcdef", 3)).toBe("abc");
    expect(keptText(42, 3)).toBe("");
    expect(keptText(null, 3)).toBe("");
  });
});

describe("keptSaves", () => {
  it("saves nothing at the page's start, however often the effect runs, and everything once it moved", () => {
    expect(keptSaves("{}", "{}", false)).toBe(false);
    expect(keptSaves("{}", "{}", false)).toBe(false);
    expect(keptSaves('{"idea":"x"}', "{}", false)).toBe(true);
    expect(keptSaves("{}", "{}", true)).toBe(true);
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

describe("parseCharacterSheetDraft", () => {
  const fields: CastFieldData[] = [
    { key: "genre", label: "Genre", tab: "Basics", kind: "list", options: ["Drama", "Western"], default: "Drama" },
    { key: "age", label: "Age", tab: "Basics", kind: "ruler", options: [20, 30, 40] },
    { key: "traits", label: "Traits", tab: "Look", kind: "multi", options: ["Freckles", "Scar"] },
    { key: "hair", label: "Hair", tab: "Look", kind: "list", options: ["Curls"], manual: true },
  ];
  const defaults: CastAnswers = { genre: "Drama" };
  it("keeps only answers the form offers", () => {
    const d = parseCharacterSheetDraft(
      { mode: "cast", details: "denim", cast: { genre: "Western", age: 30, traits: ["Scar", "Wings", 4], hair: "Bald", hair_text: "silver bob", extra: "x" }, brief: "" },
      fields,
      defaults,
    )!;
    expect(d.mode).toBe("cast");
    expect(d.cast).toEqual({ genre: "Western", age: 30, traits: ["Scar"], hair_text: "silver bob" });
  });
  it("is null for junk or a form at its start", () => {
    expect(parseCharacterSheetDraft(null, fields, defaults)).toBeNull();
    expect(parseCharacterSheetDraft([], fields, defaults)).toBeNull();
    expect(parseCharacterSheetDraft({ mode: "cast", cast: { genre: "Drama", age: "30" }, details: " " }, fields, defaults)).toBeNull();
  });
  it("falls back on an unknown tab and caps the words", () => {
    const d = parseCharacterSheetDraft({ mode: "nope", brief: "b".repeat(5000) }, fields, defaults)!;
    expect(d.mode).toBe("reference");
    expect(d.brief).toHaveLength(4000);
    expect(d.cast).toEqual(defaults);
  });
  it("sameCast ignores order and left-out answers", () => {
    expect(sameCast({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameCast({ a: ["x", "y"] }, { a: ["x", "y"] })).toBe(true);
    expect(sameCast({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe("Fashion Factory: Start over undone", () => {
  it("restore brings back the whole state as it was", () => {
    let s = fashionReducer(FASHION_START, { type: "template", id: FASHION[0].id });
    s = fashionReducer(s, { type: "next" });
    s = fashionReducer(s, { type: "element", id: "el-1" });
    s = fashionReducer(s, { type: "baseStarted", ids: ["g1", "g2"] });
    s = fashionReducer(s, { type: "pickBase", url: "/api/files/base.png" });
    const before = s;
    const reset = fashionReducer(s, { type: "reset" });
    expect(reset).toEqual(FASHION_START);
    expect(fashionReducer(reset, { type: "restore", state: before })).toEqual(before);
    expect(before.step).toBe("generation");
  });
});

describe("hookDoneLine", () => {
  it("names each verdict that has a count, in the page's order", () => {
    expect(hookDoneLine({ strong: 3, ok: 0, weak: 1, unknown: 0 })).toBe("Hook check done: 3 strong, 1 to improve");
    expect(hookDoneLine({ strong: 0, ok: 2, weak: 0, unknown: 1 })).toBe("Hook check done: 2 fine, 1 not measured");
    expect(hookDoneLine({ strong: 0, ok: 0, weak: 0, unknown: 0 })).toBe("Hook check done");
  });
});
