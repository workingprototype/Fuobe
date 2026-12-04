import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

describe("standalone tool pages", () => {
  it("run on Ctrl+Enter / Cmd+Enter, with the key shown under Run", () => {
    for (const f of [
      "src/components/av/trim-tool.tsx",
      "src/components/captions/captions-studio.tsx",
      "src/components/dub/dub-studio.tsx",
      "src/components/katana/katana-studio.tsx",
      "src/components/model3d/model3d-studio.tsx",
      "src/components/evolution/evolution-tool.tsx",
    ]) {
      const src = read(f);
      expect(src, f).toMatch(/useRunShortcut\(/);
      expect(src, f).toContain("<RunShortcutHint");
    }
    // Its own Ctrl+Enter would run Image to 3D twice next to the shared one.
    expect(read("src/components/model3d/model3d-studio.tsx")).not.toMatch(/e\.key === "Enter" && \(e\.metaKey \|\| e\.ctrlKey\)\) go\(\)/);
  });

  it("open their results in the shared viewer", () => {
    for (const f of [
      "src/components/restore/restore-tool.tsx",
      "src/components/remove-object/remove-object-tool.tsx",
      "src/components/relight/relight-tool.tsx",
      "src/components/watermark/watermark-tool.tsx",
      "src/components/body-double/body-double-tool.tsx",
      "src/components/any-angle/any-angle-tool.tsx",
    ]) {
      const src = read(f);
      expect(src, f).toContain("useOpenInViewer(");
      expect(src, f).toContain("<OpenButton");
      expect(src, f).toContain("{viewing.viewer}");
    }
  });

  it("play cover and result clips through the shared preview store, not a raw autoPlay", () => {
    expect(read("src/components/body-double/body-double-tool.tsx")).not.toMatch(/autoPlay/);
    const angle = read("src/components/any-angle/any-angle-tool.tsx");
    expect(angle).toContain('usePreviewVideo("any-angle:cover"');
    // Only the 3D view's turntable, which plays because it was asked for (its 3D view button).
    expect(angle.match(/autoPlay/g)?.length ?? 0).toBe(1);
    expect(angle).toMatch(/turning && \(\s*<video[\s\S]{0,120}autoPlay/);
  });
});
