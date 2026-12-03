import { describe, expect, it } from "vitest";
import type { Generation } from "@/lib/catalog/types";
import { menuSections, OUTPUT_ACTION_GROUPS, outputActions, viewerPrimary } from "@/lib/output-actions";
import { arrowPan, PAN_STEP, PAN_STEP_FAR } from "@/lib/zoom";
import { advancedContents } from "@/components/studio/settings-panel";

// The result viewer's first actions by what a result is, a tile's ⋯ menu in labelled sections with "Next" first (every
// action listed once), the arrow keys' pan on a zoomed picture, and what the composer's Advanced names.

let n = 0;
function gen(p: Partial<Generation> = {}): Generation {
  n++;
  return {
    id: `g${n}`,
    batchId: null,
    feature: "image",
    presetId: null,
    modelId: "nano-banana-pro",
    engine: "cloud",
    provider: "fal",
    op: "t2i",
    kind: "image",
    status: "succeeded",
    progress: 1,
    message: null,
    prompt: "a fox",
    request: { feature: "image", modelId: "nano-banana-pro", prompt: "a fox" },
    outputs: [{ url: `/api/files/outputs/d/${n}.png`, kind: "image" }],
    error: null,
    costUsd: 0,
    favorite: false,
    createdAt: 1000 + n,
    updatedAt: 1000 + n,
    completedAt: null,
    deletedAt: null,
    folderId: null,
    ...p,
  } as Generation;
}

const video = (p: Partial<Generation> = {}) => gen({ feature: "video", op: "t2v", kind: "video", modelId: "kling", outputs: [{ url: `/api/files/outputs/d/v${n}.mp4`, kind: "video" }], ...p });
const audio = (p: Partial<Generation> = {}) => gen({ feature: "audio", op: "tts", kind: "audio", modelId: "eleven", outputs: [{ url: `/api/files/outputs/d/a${n}.mp3`, kind: "audio" }], ...p });

describe("the viewer's first actions", () => {
  it("leads a picture with Animate, Edit, Upscale, then Download and Favorite", () => {
    const g = gen();
    expect(viewerPrimary(g, 0, outputActions(g, 0, { inViewer: true }))).toEqual(["animate", "edit", "upscale", "download", "favorite"]);
  });

  it("leads an Edit result with Compare when there's an original to compare with", () => {
    const g = gen({ feature: "edit", op: "edit" });
    expect(viewerPrimary(g, 0, outputActions(g, 0, { inViewer: true, compare: true }))).toEqual(["compare", "animate", "relight", "upscale", "download", "favorite"]);
    expect(viewerPrimary(g, 0, outputActions(g, 0, { inViewer: true }))[0]).toBe("animate");
  });

  it("leads a clip with Extend, Upscale and its sound (Split soundtrack once it has one)", () => {
    const silent = video();
    expect(viewerPrimary(silent, 0, outputActions(silent, 0, { inViewer: true })).slice(0, 3)).toEqual(["extend", "upscale", "add-sound"]);
    const sounded = video({ op: "v2a" });
    expect(viewerPrimary(sounded, 0, outputActions(sounded, 0, { inViewer: true })).slice(0, 3)).toEqual(["extend", "upscale", "split-soundtrack"]);
  });

  it("leads a sound with Lipsync, Change voice, Split soundtrack", () => {
    const g = audio();
    expect(viewerPrimary(g, 0, outputActions(g, 0, { inViewer: true }))).toEqual(["lipsync", "voice-change", "split-soundtrack", "download", "favorite"]);
  });

  it("leads a result in the Trash with Restore", () => {
    const g = gen({ deletedAt: 5 });
    expect(viewerPrimary(g, 0, outputActions(g, 0, { inViewer: true }))).toEqual(["restore", "download"]);
  });

  it("names only actions the result has", () => {
    const g = gen();
    const list = outputActions(g, 0, { inViewer: true });
    for (const id of viewerPrimary(g, 0, list)) expect(list.some((a) => a.id === id)).toBe(true);
  });
});

describe("a tile's ⋯ menu", () => {
  const every = (s: ReturnType<typeof menuSections>) => [...s.next, ...s.sections.flatMap((x) => x.items), ...s.destructive].map((a) => a.id);

  it("starts with the next steps, then lists every other action once in its section, the delete last", () => {
    for (const g of [gen(), gen({ feature: "edit", op: "edit" }), video(), video({ op: "v2a" }), audio(), gen({ deletedAt: 5 })]) {
      const list = outputActions(g, 0, { reuse: true, runAgain: true, account: true });
      const s = menuSections(g, 0, list);
      expect(every(s).sort()).toEqual(list.map((a) => a.id).sort());
      expect(s.sections.map((x) => x.name)).toEqual(OUTPUT_ACTION_GROUPS.filter((name) => s.sections.some((x) => x.name === name)));
      expect(s.destructive.every((a) => a.destructive)).toBe(true);
    }
  });

  it("puts a picture's Animate, Upscale and Edit under Next", () => {
    const g = gen();
    expect(menuSections(g, 0, outputActions(g, 0)).next.map((a) => a.id)).toEqual(["animate", "upscale", "edit"]);
  });

  it("takes its next steps from what the menu holds (a tile's pill keeps Animate)", () => {
    const g = gen();
    const menu = outputActions(g, 0).filter((a) => a.placement === "menu");
    expect(menuSections(g, 0, menu).next.map((a) => a.id)).toEqual(["upscale", "edit"]);
  });

  it("has no Next for a result still running", () => {
    const g = gen({ status: "running" });
    expect(menuSections(g, 0, outputActions(g, 0)).next).toEqual([]);
  });
});

describe("panning a zoomed picture with the arrows", () => {
  it("moves a step each way, further with Shift, and ignores other keys", () => {
    expect(arrowPan("ArrowLeft")).toEqual([-PAN_STEP, 0]);
    expect(arrowPan("ArrowRight")).toEqual([PAN_STEP, 0]);
    expect(arrowPan("ArrowUp")).toEqual([0, -PAN_STEP]);
    expect(arrowPan("ArrowDown", true)).toEqual([0, PAN_STEP_FAR]);
    expect(arrowPan("z")).toBeNull();
  });
});

describe("the composer's Advanced", () => {
  it("names what it holds", () => {
    expect(advancedContents(true, true)).toBe("Model settings, seed, negative prompt");
    expect(advancedContents(false, true)).toBe("Seed, negative prompt");
    expect(advancedContents(false, false)).toBe("Seed");
  });
});
