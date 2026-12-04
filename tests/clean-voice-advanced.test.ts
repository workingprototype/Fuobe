import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLEAN_ADVANCED_DEFAULTS, cleanAdvancedChanged } from "@/lib/av/clean-voice";

describe("Clean up voice: Advanced (Model, Quality, Level)", () => {
  it("counts what differs from its default", () => {
    expect(cleanAdvancedChanged(CLEAN_ADVANCED_DEFAULTS)).toBe(0);
    expect(cleanAdvancedChanged({ ...CLEAN_ADVANCED_DEFAULTS, quality: "fast" })).toBe(1);
    expect(cleanAdvancedChanged({ ...CLEAN_ADVANCED_DEFAULTS, quality: "fast", level: "voice" })).toBe(2);
    expect(cleanAdvancedChanged({ model: "laughter", quality: "full", level: "voice" })).toBe(3);
  });

  it("the page starts from the same defaults and keeps Strength and Background in view", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src/components/audio-tools/clean-voice-tool.tsx"), "utf8");
    for (const k of ["model", "quality", "level"]) expect(src).toContain(`(CLEAN_ADVANCED_DEFAULTS.${k})`);
    const advanced = src.indexOf('id="clean-voice.advanced"');
    expect(advanced).toBeGreaterThan(0);
    for (const before of ['label="Strength"', 'label="Background"']) expect(src.indexOf(before)).toBeLessThan(advanced);
    for (const inside of ['label="Model"', 'label="Quality"', 'label="Level"']) expect(src.indexOf(inside)).toBeGreaterThan(advanced);
  });
});
