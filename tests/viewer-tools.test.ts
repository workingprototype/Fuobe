import { afterEach, describe, expect, it, vi } from "vitest";
import type { Generation, OutputFile } from "@/lib/catalog/types";
import { canCopyImage, copyImage } from "@/lib/clipboard";
import { continueFromFrameHref, frameHandOffs, outputActions } from "@/lib/output-actions";
import { DEFAULT_FPS, frameFileName, frameRate, lastFrameAt, nextSpeed, SPEEDS, speedLabel, stepTime } from "@/lib/video-frame";
import { actualScale, clampZoom, FIT, fitBox, maxScale, toggleZoom, wheelFactor, zoomAt } from "@/lib/zoom";

const gen = (p: Partial<Generation> = {}): Generation =>
  ({
    id: "g1",
    feature: "image",
    modelId: "oss-z-image",
    engine: "open",
    provider: "comfyui",
    op: "t2i",
    kind: "image",
    status: "succeeded",
    prompt: "a perfume bottle on marble",
    request: { feature: "image", modelId: "oss-z-image", prompt: "a perfume bottle on marble" },
    outputs: [{ url: "/api/files/a.png", kind: "image" } as OutputFile],
    createdAt: 0,
    ...p,
  }) as Generation;

describe("zoom", () => {
  const fitted = { width: 400, height: 300 };
  const box = { width: 600, height: 300 };

  it("keeps the scale between fit and the most, and fit has no pan", () => {
    expect(clampZoom({ scale: 0.5, x: 40, y: 10 }, fitted, box, 4)).toEqual(FIT);
    expect(clampZoom({ scale: 9, x: 0, y: 0 }, fitted, box, 4).scale).toBe(4);
  });

  it("pans no further than the picture's edge, and not at all along a side that still fits", () => {
    // 2×: 800 × 600 in a 600 × 300 box → 100 px either way across, 150 px up and down.
    expect(clampZoom({ scale: 2, x: 500, y: -500 }, fitted, box, 4)).toEqual({ scale: 2, x: 100, y: -150 });
    // 1.25×: 500 wide in a 600 box → no sideways pan.
    expect(clampZoom({ scale: 1.25, x: 80, y: 0 }, fitted, box, 4).x).toBe(0);
  });

  it("zooms at a point and keeps that spot of the picture under it", () => {
    const p = { x: 50, y: 30 };
    const z = zoomAt(FIT, 2, p, fitted, box, 4);
    // The picture point under p before (p / 1) is under p after: (p - t) / s stays the same.
    expect((p.x - z.x) / z.scale).toBeCloseTo(p.x);
    expect((p.y - z.y) / z.scale).toBeCloseTo(p.y);
  });

  it("toggles between fit and 100% (2× for a small picture)", () => {
    expect(toggleZoom(FIT, 3, { x: 0, y: 0 }, fitted, box).scale).toBe(3);
    expect(toggleZoom(FIT, 1, { x: 0, y: 0 }, fitted, box).scale).toBe(2);
    expect(toggleZoom({ scale: 3, x: 20, y: 10 }, 3, { x: 0, y: 0 }, fitted, box)).toEqual(FIT);
  });

  it("measures 100% and the most it zooms", () => {
    expect(actualScale({ width: 2048, height: 1536 }, { width: 512, height: 384 })).toBe(4);
    expect(actualScale({ width: 0, height: 0 }, { width: 512, height: 384 })).toBe(1);
    expect(maxScale(4)).toBe(8);
    expect(maxScale(1)).toBe(4);
  });

  it("turns the wheel into a zoom factor: down zooms out, up zooms in, a pinch moves faster", () => {
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(-10, 0, true)).toBeGreaterThan(wheelFactor(-10));
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-48));
  });

  it("fits a picture to a box without growing it past its own pixels", () => {
    expect(fitBox({ width: 2000, height: 1000 }, { width: 500, height: 500 })).toEqual({ width: 500, height: 250 });
    expect(fitBox({ width: 200, height: 100 }, { width: 500, height: 500 })).toEqual({ width: 200, height: 100 });
    expect(fitBox({ width: 0, height: 100 }, { width: 500, height: 500 })).toEqual({ width: 0, height: 0 });
  });
});

describe("video frame tools", () => {
  it("reads the run's frame rate, else 24", () => {
    expect(frameRate({ fps: 30 })).toBe(30);
    expect(frameRate({ fps: "25" })).toBe(25);
    expect(frameRate({ fps: 0 })).toBe(DEFAULT_FPS);
    expect(frameRate(undefined)).toBe(DEFAULT_FPS);
  });

  it("steps one frame and stays inside the clip", () => {
    expect(stepTime(1, 1, 25, 10)).toBeCloseTo(1.04);
    expect(stepTime(1, -1, 25, 10)).toBeCloseTo(0.96);
    expect(stepTime(0.01, -1, 24, 10)).toBe(0);
    expect(stepTime(9.99, 1, 24, 10)).toBeCloseTo(lastFrameAt(10));
    expect(stepTime(NaN, 1, 24, NaN)).toBeCloseTo(1 / 24);
  });

  it("moves through the speeds and stops at the ends", () => {
    expect(SPEEDS[0]).toBe(0.25);
    expect(SPEEDS[SPEEDS.length - 1]).toBe(2);
    expect(nextSpeed(1, 1)).toBe(1.25);
    expect(nextSpeed(1, -1)).toBe(0.75);
    expect(nextSpeed(2, 1)).toBe(2);
    expect(nextSpeed(0.25, -1)).toBe(0.25);
    expect(nextSpeed(1.1, 1)).toBe(1.25);
    expect(nextSpeed(1.1, -1)).toBe(1);
    expect(speedLabel(0.5)).toBe("0.5×");
  });

  it("names a frame after its clip and its time", () => {
    expect(frameFileName("sunset-clip.mp4", 3.256)).toBe("sunset-clip-frame-3.26s.png");
    expect(frameFileName("clip", 0)).toBe("clip-frame-0s.png");
    expect(lastFrameAt(5)).toBeCloseTo(4.95);
    expect(lastFrameAt(NaN)).toBe(0);
  });
});

describe("result actions", () => {
  const ids = (g: Generation, ctx = {}) => outputActions(g, 0, ctx).map((a) => a.id);

  it("offers Copy picture on pictures only where the browser can copy one", () => {
    expect(ids(gen(), { copyImage: true })).toContain("copy-image");
    expect(ids(gen())).not.toContain("copy-image");
    const clip = gen({ kind: "video", op: "t2v", outputs: [{ url: "/api/files/a.mp4", kind: "video" } as OutputFile] });
    expect(ids(clip, { copyImage: true })).not.toContain("copy-image");
  });

  it("offers Run again beside Download and Favorite where the view can run it", () => {
    const list = outputActions(gen(), 0, { runAgain: true });
    expect(list.find((a) => a.id === "run-again")).toMatchObject({ label: "Run again", placement: "bar" });
    expect(ids(gen())).not.toContain("run-again");
    expect(ids(gen({ status: "failed" }), { runAgain: true })).not.toContain("run-again");
  });

  it("leaves out the hand-off to the tool the result is shown in", () => {
    expect(ids(gen())).toEqual(expect.arrayContaining(["recolor", "new-angle"]));
    const recolor = ids(gen(), { leaveOut: ["recolor"] });
    expect(recolor).not.toContain("recolor");
    expect(recolor).toEqual(expect.arrayContaining(["new-angle", "download", "animate"]));
    expect(ids(gen(), { leaveOut: ["new-angle"] })).not.toContain("new-angle");
  });

  it("Recolor and Any Angle results give the action strip a row of its own, without their own tool's hand-off", async () => {
    const fs = await import("node:fs");
    const read = (p: string) => fs.readFileSync(`${process.cwd()}/${p}`, "utf8");
    for (const [file, own] of [
      ["src/components/recolor/recolor-result.tsx", "recolor"],
      ["src/components/any-angle/any-angle-tool.tsx", "new-angle"],
    ] as const) {
      const src = read(file);
      const strip = src.match(/<TileActions [^>]*\/>/)?.[0] ?? "";
      expect(strip, file).toMatch(/className="basis-full /);
      expect(strip, file).not.toMatch(/flex-1/);
      expect(src, file).toContain(`leaveOut: ["${own}"]`);
    }
  });

  it("hands a frame to the picture studios by the links they read", () => {
    const url = "/api/files/frame.png";
    const list = frameHandOffs(url);
    expect(list.map((a) => a.id)).toEqual(["edit", "animate", "upscale", "reference"]);
    const all = outputActions(gen({ outputs: [{ url, kind: "image" } as OutputFile] }), 0);
    for (const a of list) expect(a.href).toBe(all.find((x) => x.id === a.id)?.href);
    expect(continueFromFrameHref(url)).toBe(`/video?image=${encodeURIComponent(url)}`);
  });
});

describe("copyImage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is off where the browser has no ClipboardItem", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { write: vi.fn() } });
    expect(canCopyImage()).toBe(false);
    expect(await copyImage("/api/files/a.png")).toBe(false);
  });

  it("writes the PNG as a promise, in the same tick as the click", async () => {
    const items: Record<string, unknown>[] = [];
    class Item {
      constructor(data: Record<string, unknown>) {
        items.push(data);
      }
    }
    const write = vi.fn(async () => {});
    vi.stubGlobal("window", { ClipboardItem: Item });
    vi.stubGlobal("ClipboardItem", Item);
    vi.stubGlobal("navigator", { clipboard: { write } });
    const png = new Blob(["x"], { type: "image/png" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(png, { headers: { "content-type": "image/png" } })));
    const done = copyImage("/api/files/a.png");
    // Already written before the first await resolves.
    expect(write).toHaveBeenCalledTimes(1);
    expect(items[0]["image/png"]).toBeInstanceOf(Promise);
    expect(await done).toBe(true);
    expect(((await items[0]["image/png"]) as Blob).type).toBe("image/png");
  });
});
