import { describe, expect, it } from "vitest";
import { keptText } from "@/lib/kept-draft";
import { MAX_FRAMES } from "@/lib/catalog/storyboard";
import { parseStoryboardDraft } from "@/lib/storyboard-draft";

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
