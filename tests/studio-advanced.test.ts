import { describe, expect, it } from "vitest";
import { changedSettings, defaultValues, MIXED_PRESETS } from "@/lib/catalog/mixed-media";
import { coveredFirst, SHORTS_PRESETS } from "@/lib/catalog/shorts";
import { contentFactoryChanged, episodeAdvancedChanged, facelessStartChanged, firstWithSelected, katanaChanged, shortsChanged } from "@/lib/studio-advanced";

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

describe("firstWithSelected", () => {
  it("shows the first ones and says how many are folded away", () => {
    const r = firstWithSelected(items(45), 12, null);
    expect(r.shown.map((x) => x.id)).toEqual(items(12).map((x) => x.id));
    expect(r.hidden).toBe(33);
  });

  it("keeps a pick further down shown, after the first ones", () => {
    const r = firstWithSelected(items(45), 12, "p30");
    expect(r.shown).toHaveLength(13);
    expect(r.shown.at(-1)?.id).toBe("p30");
    expect(r.hidden).toBe(32);
  });

  it("adds nothing for a pick already among the first ones, or one not in the list", () => {
    expect(firstWithSelected(items(45), 12, "p3").shown).toHaveLength(12);
    expect(firstWithSelected(items(45), 12, "custom-1").shown).toHaveLength(12);
  });

  it("shows everything when asked, or when the list is short", () => {
    expect(firstWithSelected(items(45), 12, null, true)).toEqual({ shown: items(45), hidden: 0 });
    expect(firstWithSelected(items(9), 12, null)).toEqual({ shown: items(9), hidden: 0 });
  });

  it("keeps the order: Shorts' first presets are the ones with a real cover first", () => {
    const list = coveredFirst(SHORTS_PRESETS);
    expect(firstWithSelected(list, 12, null).shown).toEqual(list.slice(0, 12));
  });
});

describe("Advanced changed counts", () => {
  it("Shorts: language and a model other than the default", () => {
    expect(shortsChanged({ language: "auto", picked: "", defaultModel: "a" })).toBe(0);
    expect(shortsChanged({ language: "auto", picked: "a", defaultModel: "a" })).toBe(0);
    expect(shortsChanged({ language: "Spanish", picked: "b", defaultModel: "a" })).toBe(2);
  });

  it("Content Factory: against the brief's genre and animation, and the fixed defaults", () => {
    const base = { genre: "kids", animation: "seamless" };
    const v = { genre: "kids", animation: "seamless", episodes: 1, review: false, mode: "here" as const };
    expect(contentFactoryChanged(v, base)).toBe(0);
    expect(contentFactoryChanged({ ...v, genre: "education" }, base)).toBe(1);
    expect(contentFactoryChanged({ ...v, episodes: 3, voice: { kind: "sample" }, review: true, mode: "claude" }, base)).toBe(4);
    expect(contentFactoryChanged({ ...v, animation: "fully-animated" }, base)).toBe(1);
  });

  it("Faceless start: a reference link or a script", () => {
    expect(facelessStartChanged({ reference: "  ", script: null })).toBe(0);
    expect(facelessStartChanged({ reference: "https://youtube.com/@x", script: { name: "a.txt", text: "hi" } })).toBe(2);
  });

  it("Faceless settings: only what is offered, and only a pick that differs from the default", () => {
    expect(episodeAdvancedChanged({})).toBe(0);
    expect(episodeAdvancedChanged({ video: [undefined, "h3"], music: ["sonilo", "sonilo"], quality: ["720p", "720p"] })).toBe(0);
    expect(episodeAdvancedChanged({ video: ["omni", "h3"], music: ["ace", "sonilo"], quality: ["1080p", "720p"] })).toBe(3);
    expect(episodeAdvancedChanged({ video: undefined, quality: ["1080p", "720p"] })).toBe(1);
  });

  it("Katana: instructions, a model other than the first, the soundtrack left out", () => {
    expect(katanaChanged({ instructions: " ", picked: "a", defaultModel: "a", keepAudio: true })).toBe(0);
    expect(katanaChanged({ instructions: "keep the jacket", picked: "b", defaultModel: "a", keepAudio: false })).toBe(3);
  });

  it("Mixed Media: settings that differ from the preset's defaults", () => {
    const p = MIXED_PRESETS.find((x) => x.settings.length >= 2)!;
    expect(changedSettings(p, defaultValues(p))).toBe(0);
    expect(changedSettings(p, undefined)).toBe(0);
    const first = p.settings[0];
    const other = first.type === "color" ? (first.default.toLowerCase() === "#123456" ? "#654321" : "#123456") : first.type === "select" ? first.options.find((o) => o.value !== first.default)!.value : "something else";
    expect(changedSettings(p, { ...defaultValues(p), [first.key]: other })).toBe(1);
  });
});
