import { describe, expect, it } from "vitest";
import type { ModelDef } from "@/lib/catalog/types";
import type { DraftValue } from "@/lib/guest-draft";
import {
  filesKey,
  historyStep,
  keptFiles,
  memoryKey,
  moveItem,
  parseMemory,
  pushPrompt,
  remember,
  rememberable,
  rememberedDraft,
  restoredFiles,
  sameParams,
  sameRunSoon,
  untouchedDefault,
  type MemoryCheck,
} from "@/lib/studio-memory";

const model = (id: string, engine: "cloud" | "open", options: ModelDef["options"] = {}, defaults: ModelDef["defaults"] = {}): ModelDef =>
  ({ id, name: id, engine, kind: "video", routes: [], options, defaults }) as unknown as ModelDef;

const kling = model("kling", "cloud", { aspectRatios: ["16:9", "9:16", "1:1"], durations: [5, 10], resolutions: ["720p", "1080p"], audio: true, controls: [{ param: "quality", label: "Quality", values: ["fast", "best"] }] }, { aspectRatio: "16:9", duration: 5 });
const veo = model("veo", "cloud", { aspectRatios: ["16:9"], durations: [8] }, { duration: 8 });
const wan = model("wan", "open", { durations: [5] }, { duration: 5 });

const check = (o: Partial<MemoryCheck> = {}): MemoryCheck => ({
  engine: "cloud",
  models: [kling, veo, wan],
  current: (id) => (id === "kling-old" ? "kling" : id),
  usable: () => true,
  studioDefaults: { cloud: "veo", open: "wan" },
  viewerDefaults: { cloud: "veo", open: "wan" },
  ...o,
});

describe("the last model and settings", () => {
  it("keeps plain settings only: no seed, words, shots or files", () => {
    const kept = rememberable(
      { aspectRatio: "9:16", duration: 10, seed: 42, numOutputs: 2, shots: [{ prompt: "x", duration: 5 }], keyframeTimes: [0, 5], extra: { quality: "best", lyrics: "la", motionPaths: {} } },
      kling,
    );
    expect(kept).toEqual({ aspectRatio: "9:16", duration: 10, numOutputs: 2, extra: { quality: "best" } });
  });

  it("drops values the model does not take", () => {
    expect(rememberable({ aspectRatio: "4:3", duration: 7, resolution: "1080p", generateAudio: false, extra: { quality: "ultra" } }, kling)).toEqual({ resolution: "1080p", generateAudio: false });
    expect(rememberable({ generateAudio: false, draft: true }, veo)).toEqual({});
  });

  it("brings a model's own choices back after a reload, and keeps the other engine's", () => {
    let memory = remember({}, "cloud", kling, { duration: 10, extra: { quality: "best" } });
    memory = remember(parseMemory(JSON.stringify(memory)), "open", wan, { duration: 5 });
    const read = parseMemory(JSON.stringify(memory));
    expect(read.cloud?.params.extra).toEqual({ quality: "best" });
    expect(rememberedDraft(read, check())?.params).toEqual({ aspectRatio: "16:9", duration: 10, extra: { quality: "best" } });
    // A choice the model no longer offers is left out when it is used.
    expect(rememberedDraft(parseMemory(JSON.stringify({ cloud: { modelId: "kling", params: { extra: { quality: "ultra", on: true } } } })), check())?.params.extra).toBeUndefined();
  });

  it("reads back only what parses", () => {
    expect(parseMemory(null)).toEqual({});
    expect(parseMemory("{nope")).toEqual({});
    expect(parseMemory(JSON.stringify({ cloud: { modelId: "kling", params: { duration: 10, seed: 3 } }, open: { modelId: 5 } }))).toEqual({ cloud: { modelId: "kling", params: { duration: 10 } } });
  });

  it("stores one entry per engine", () => {
    const m = remember({}, "cloud", kling, { duration: 10, seed: 1 });
    expect(remember(m, "open", wan, { duration: 5 })).toEqual({ cloud: { modelId: "kling", params: { duration: 10 } }, open: { modelId: "wan", params: { duration: 5 } } });
    expect(memoryKey("video")).toBe("fuobe.studioMemory.video");
  });

  it("opens on the remembered model with its settings over the model's defaults", () => {
    expect(rememberedDraft({ cloud: { modelId: "kling", params: { duration: 10 } } }, check())).toEqual({ modelId: "kling", params: { aspectRatio: "16:9", duration: 10 } });
  });

  it("follows a retired model to its replacement", () => {
    expect(rememberedDraft({ cloud: { modelId: "kling-old", params: {} } }, check())?.modelId).toBe("kling");
  });

  it("falls back to today's default when the model can't be used", () => {
    const memory = { cloud: { modelId: "kling", params: { duration: 10 } } };
    expect(rememberedDraft(memory, check({ usable: (m) => m.id !== "kling" }))).toBeNull();
    expect(rememberedDraft(memory, check({ models: [veo] }))).toBeNull();
    expect(rememberedDraft(memory, check({ engine: "open" }))).toBeNull();
    expect(rememberedDraft({}, check())).toBeNull();
  });

  it("leaves the studio default to the viewer's stand-in", () => {
    const memory = { cloud: { modelId: "veo", params: {} } };
    expect(rememberedDraft(memory, check({ viewerDefaults: { cloud: "kling", open: "wan" } }))).toBeNull();
    expect(rememberedDraft(memory, check())?.modelId).toBe("veo");
  });

  it("applies only to a draft nobody has changed", () => {
    const defaultsOf = (id: string) => [kling, veo, wan].find((m) => m.id === id)?.defaults;
    expect(untouchedDefault({ modelId: "veo", params: { duration: 8 } }, ["veo"], defaultsOf)).toBe(true);
    expect(untouchedDefault({ modelId: "veo", params: { duration: 8, numOutputs: undefined } }, ["veo"], defaultsOf)).toBe(true);
    expect(untouchedDefault({ modelId: "veo", params: { duration: 8, numOutputs: 2 } }, ["veo"], defaultsOf)).toBe(false);
    expect(untouchedDefault({ modelId: "kling", params: { aspectRatio: "16:9", duration: 5 } }, ["veo"], defaultsOf)).toBe(false);
  });

  it("compares settings whatever their order", () => {
    expect(sameParams({ a: 1, extra: { y: 1, x: 2 } } as never, { extra: { x: 2, y: 1 }, a: 1 } as never)).toBe(true);
    expect(sameParams({ duration: 5 }, { duration: 6 })).toBe(false);
  });
});

describe("attachments kept across a reload", () => {
  const up = (id: string, extra: Partial<DraftValue> = {}): DraftValue => ({ id, ref: `/api/files/${id}.png`, preview: `/api/files/${id}.png`, kind: "image", ...extra });

  it("keeps files on the server, not local ones, uploads in flight or files kept for a guest", () => {
    const kept = keptFiles({
      slots: { image: up("a"), endImage: { id: "b", ref: "", preview: "blob:x", kind: "image", uploading: true }, video: null },
      refs: [up("c"), { id: "d", ref: "/api/files/x", preview: "", kind: "image", held: "d" }],
    });
    expect(kept).toEqual({ slots: { image: up("a") }, refs: [up("c")] });
    expect(keptFiles({ slots: { image: null }, refs: [] })).toBeNull();
  });

  it("brings back only this studio's own slots, and references where it takes them", () => {
    const raw = JSON.stringify({ slots: { image: up("a"), voiceAudio: up("v"), endImage: { ref: "blob:y", preview: "blob:y", kind: "image" } }, refs: [up("c")], refClips: [up("k")] });
    expect(restoredFiles(raw, ["image", "endImage"], true)).toEqual({ slots: { image: up("a") }, refs: [up("c")], refClips: [up("k")] });
    expect(restoredFiles(raw, ["image"], false)).toEqual({ slots: { image: up("a") }, refs: [], refClips: [up("k")] });
    expect(restoredFiles(JSON.stringify({ slots: { image: up("a") }, refs: [] }), ["video"], false)).toBeNull();
    expect(restoredFiles("{bad", ["image"], true)).toBeNull();
    expect(filesKey("/video", "video")).toBe("fuobe:draft-files:/video|video");
  });
});

describe("recent prompts", () => {
  it("puts the newest first, once, trimmed, at most twenty", () => {
    expect(pushPrompt(["b", "a"], "  a ")).toEqual(["a", "b"]);
    expect(pushPrompt(["a"], "   ")).toEqual(["a"]);
    const many = Array.from({ length: 25 }, (_, i) => `p${i}`);
    expect(pushPrompt(many, "new")).toHaveLength(20);
  });

  it("walks back with Up and forward with Down, past the newest to an empty box", () => {
    const h = ["newest", "older", "oldest"];
    expect(historyStep(h, null, "up")).toEqual({ at: 0, text: "newest" });
    expect(historyStep(h, 0, "up")).toEqual({ at: 1, text: "older" });
    expect(historyStep(h, 2, "up")).toBeNull();
    expect(historyStep(h, 1, "down")).toEqual({ at: 0, text: "newest" });
    expect(historyStep(h, 0, "down")).toEqual({ at: null, text: "" });
    expect(historyStep(h, null, "down")).toBeNull();
    expect(historyStep([], null, "up")).toBeNull();
  });
});

describe("the same run pressed again", () => {
  it("asks only for the same draft within the window", () => {
    const last = { print: "p1", at: 1000 };
    expect(sameRunSoon(last, "p1", 2500)).toBe(true);
    expect(sameRunSoon(last, "p2", 2500)).toBe(false);
    expect(sameRunSoon(last, "p1", 4000)).toBe(false);
    expect(sameRunSoon(null, "p1", 1000)).toBe(false);
  });
});

describe("reordering references", () => {
  it("moves one item, leaving the rest in order", () => {
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 1, 2)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], -1, 0)).toEqual(["a", "b"]);
  });
});
