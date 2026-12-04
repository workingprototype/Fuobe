import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { offlineRestorePrompt, restoreAdvancedChanged, restoreNegative } from "@/lib/catalog/restore";

const off = { refine: false, upscale: false, deinterlace: false };

describe("Restore's Advanced (negative words, Restore to 4K, Then upscale, Interlaced source)", () => {
  it("counts what differs from its default", () => {
    expect(restoreAdvancedChanged({ negative: restoreNegative(), ...off })).toBe(0);
    // Spaces around the words are no change.
    expect(restoreAdvancedChanged({ negative: `  ${restoreNegative()}\n`, ...off })).toBe(0);
    expect(restoreAdvancedChanged({ negative: "cars, phones", ...off })).toBe(1);
    // Emptied words differ from the default too.
    expect(restoreAdvancedChanged({ negative: "", ...off })).toBe(1);
    // A hand-off with ?then=upscale.
    expect(restoreAdvancedChanged({ negative: restoreNegative(), ...off, upscale: true })).toBe(1);
    expect(restoreAdvancedChanged({ negative: "cars", refine: true, upscale: true, deinterlace: true })).toBe(4);
  });

  it("compares with the default it is given", () => {
    expect(restoreAdvancedChanged({ negative: "a, b", ...off }, "a, b")).toBe(0);
    expect(restoreAdvancedChanged({ negative: restoreNegative(), ...off }, "a, b")).toBe(1);
  });

  it("Fuobe's template keeps the default words", () => {
    expect(restoreAdvancedChanged({ negative: offlineRestorePrompt("a station in 1896").negative, ...off })).toBe(0);
  });

  it("the page keeps the scene, the reference and Restore in view, the rest under one remembered Advanced", () => {
    const tool = fs.readFileSync(path.join(__dirname, "..", "src/components/restore/restore-tool.tsx"), "utf8");
    const advanced = tool.indexOf('id="restore.advanced"');
    expect(advanced).toBeGreaterThan(0);
    for (const inside of ['id="restore-negative"', 'id="restore-4k"', 'id="restore-upscale"', 'id="restore-interlaced"']) expect(tool.indexOf(inside)).toBeGreaterThan(advanced);
    for (const before of ['id="restore-prompt"', 'label="Reference"']) expect(tool.indexOf(before)).toBeLessThan(advanced);
  });
});
