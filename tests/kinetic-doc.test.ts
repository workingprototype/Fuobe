import { describe, expect, it } from "vitest";
import { entryBySlug, startRecipe } from "@/lib/motion/kinetic-catalog";
import { docFrom, exportMore, setExport, setFps } from "@/lib/motion/kinetic-doc";
import { DEFAULT_EXPORT } from "@/lib/motion/recipe";

describe("the export sheet's Advanced (frame rate, motion blur, shutter)", () => {
  const e = entryBySlug("big-number")!;
  const start = startRecipe(e);
  const doc = docFrom(start);

  it("names what is inside and counts nothing at the scene's start", () => {
    expect(start.export).toMatchObject({ blurSamples: DEFAULT_EXPORT.blurSamples, shutter: DEFAULT_EXPORT.shutter });
    expect(exportMore(start, start)).toEqual({ names: ["Frame rate", "Motion blur", "Shutter"], changed: 0 });
  });

  it("counts a frame rate that differs from the scene's own", () => {
    const other = start.fps === 60 ? 30 : 60;
    expect(exportMore(setFps(doc, other).recipe, start).changed).toBe(1);
  });

  it("counts motion blur and shutter against the export defaults", () => {
    expect(exportMore(setExport(doc, { shutter: 90 }).recipe, start).changed).toBe(1);
    expect(exportMore(setExport(doc, { shutter: 90, blurSamples: 1 }).recipe, start).changed).toBe(2);
    // Format and quality sit outside Advanced.
    expect(exportMore(setExport(doc, { format: "webm", quality: "high" }).recipe, start).changed).toBe(0);
  });
});
