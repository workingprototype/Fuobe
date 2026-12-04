import { describe, expect, it } from "vitest";
import { applyPreset, CONTROLS, gradeChanged, MORE_GROUPS, NEUTRAL, PRESETS, type Grade } from "@/lib/grade";

const ALL = ["Light", "Color", "Split tone", "Effects"] as const;

describe("gradeChanged", () => {
  it("counts nothing at neutral", () => {
    expect(gradeChanged(NEUTRAL)).toBe(0);
    expect(gradeChanged(NEUTRAL, ALL)).toBe(0);
  });

  it("counts a changed slider in the asked groups only", () => {
    const g: Grade = { ...NEUTRAL, temperature: 10 };
    expect(gradeChanged(g)).toBe(1);
    expect(gradeChanged(g, ["Light"])).toBe(0);
    expect(gradeChanged({ ...NEUTRAL, exposure: 5 })).toBe(0);
    expect(gradeChanged({ ...NEUTRAL, exposure: 5 }, ["Light"])).toBe(1);
  });

  it("counts a split-tone hue only while the split tone has strength", () => {
    expect(gradeChanged({ ...NEUTRAL, splitShadowHue: 100 })).toBe(0);
    expect(gradeChanged({ ...NEUTRAL, splitShadowHue: 100, splitAmount: 20 })).toBe(2);
    expect(gradeChanged({ ...NEUTRAL, splitAmount: 20 })).toBe(1);
  });

  it("keeps Light out of More", () => {
    expect(MORE_GROUPS).toEqual(["Color", "Split tone", "Effects"]);
  });

  it("matches each look's own values", () => {
    for (const p of PRESETS) {
      const g = applyPreset(p);
      const expected = CONTROLS.filter(
        (c) => MORE_GROUPS.includes(c.group) && g[c.key] !== NEUTRAL[c.key] && !(c.group === "Split tone" && c.key !== "splitAmount" && !g.splitAmount),
      ).length;
      expect(gradeChanged(g), p.id).toBe(expected);
      const hue = (k: keyof Grade) => k === "splitShadowHue" || k === "splitHighlightHue";
      const keys = (Object.keys(p.grade) as (keyof Grade)[]).filter((k) => p.grade[k] !== NEUTRAL[k] && (!hue(k) || g.splitAmount !== 0));
      expect(gradeChanged(g, ALL), p.id).toBe(keys.length);
    }
  });
});
