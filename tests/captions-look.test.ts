import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { captionLookChanged, DEFAULT_CAPTION_LOOK } from "@/lib/av/captions";

describe("Captions: Size, position and colour", () => {
  it("counts what differs from a new project's look", () => {
    expect(captionLookChanged(DEFAULT_CAPTION_LOOK, "open")).toBe(0);
    expect(captionLookChanged(DEFAULT_CAPTION_LOOK, "veed")).toBe(0);
    // Another style alone is no change here: the tiles stay in view.
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, style: "neon" }, "open")).toBe(0);
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, position: "top" }, "open")).toBe(1);
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, color: "#ff0000", size: "L" }, "open")).toBe(2);
    expect(captionLookChanged({ style: "bold", size: "S", position: "top", color: "#00ff00" }, "auto")).toBe(3);
  });

  it("counts only what this burner draws", () => {
    // VEED sizes the text by its preset: the size isn't offered there.
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, size: "L" }, "veed")).toBe(0);
    // The open burner draws at the top or the bottom: Middle falls back to the bottom.
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, position: "center" }, "open")).toBe(0);
    expect(captionLookChanged({ ...DEFAULT_CAPTION_LOOK, position: "center" }, "auto")).toBe(1);
  });

  it("the page keeps the style tiles in view, the rest one tap away, and every choice moves with the arrow keys", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src/components/captions/captions-studio.tsx"), "utf8");
    const more = src.indexOf('id="captions.style.more"');
    expect(more).toBeGreaterThan(src.indexOf('aria-label="Caption style"'));
    for (const inside of ['aria-label="Size"', 'aria-label="Position"', 'aria-label="Caption colour"']) expect(src.indexOf(inside)).toBeGreaterThan(more);
    expect(src.match(/role="radiogroup"[^>]*onKeyDown=\{radioKeys\}/g)?.length).toBe(4);
  });
});
