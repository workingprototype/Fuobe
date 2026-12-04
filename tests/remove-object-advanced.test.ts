import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chooseEraser, erasersFor, REMOVE, removeAdvancedChanged } from "@/lib/catalog/remove-object";

const idOf = (c: ReturnType<typeof chooseEraser>) => ("eraser" in c ? c.eraser.id : undefined);

describe("Remove object: Advanced (Eraser, Mask expansion, Original sound)", () => {
  it("counts nothing when everything is as the page picks it", () => {
    expect(removeAdvancedChanged({})).toBe(0);
    const d = idOf(chooseEraser({ engine: "cloud", mode: "type" }));
    expect(removeAdvancedChanged({ eraser: d, defaultEraser: d, maskGrow: REMOVE.maskGrow.default, sound: "everything", soundDefault: "everything" })).toBe(0);
  });

  it("counts another eraser, another mask expansion and another sound, one each", () => {
    const d = idOf(chooseEraser({ engine: "cloud", mode: "type" }));
    const other = erasersFor("cloud", "type").find((e) => !e.effects && e.id !== d)?.id;
    expect(other).toBeTruthy();
    expect(removeAdvancedChanged({ eraser: other, defaultEraser: d })).toBe(1);
    expect(removeAdvancedChanged({ maskGrow: 12 })).toBe(1);
    expect(removeAdvancedChanged({ sound: "dialogue", soundDefault: "everything" })).toBe(1);
    // Asked for what the default is anyway: no change.
    expect(removeAdvancedChanged({ sound: "music-effects", soundDefault: "music-effects" })).toBe(0);
    expect(removeAdvancedChanged({ eraser: other, defaultEraser: d, maskGrow: 0, sound: "dialogue", soundDefault: "everything" })).toBe(3);
  });

  it("leaves out what the page doesn't show", () => {
    // No eraser list (one eraser, or shadows and reflections): the pick isn't counted.
    expect(removeAdvancedChanged({ eraser: undefined, defaultEraser: "kling-o3" })).toBe(0);
    // No Mask expansion (not H3), no sound to put back.
    expect(removeAdvancedChanged({ maskGrow: undefined, sound: undefined, soundDefault: "everything" })).toBe(0);
  });

  it("the page keeps how you point, what to remove and the eraser's one line in view, the rest under Advanced", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src/components/remove-object/remove-object-tool.tsx"), "utf8");
    const advanced = src.indexOf('id="remove-object.advanced"');
    expect(advanced).toBeGreaterThan(0);
    for (const before of ['label="How do you point at it?"', 'id="remove-what"', 'aria-label="Shadows and reflections too"', "{eraser.label}</span> · {eraser.note}"]) expect(src.indexOf(before)).toBeLessThan(advanced);
    for (const inside of ["<EraserList options", 'label="Mask expansion"', "<OriginalSoundPicker"]) expect(src.indexOf(inside)).toBeGreaterThan(advanced);
  });
});
