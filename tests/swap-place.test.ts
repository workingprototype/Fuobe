import { describe, expect, it } from "vitest";
import {
  cutDraftFor,
  DEFAULT_SETTINGS,
  keptCutDrafts,
  newShot,
  nextStage,
  swapPlace,
  swapPlaceParams,
  withCutDraft,
  type SwapClip,
  type SwapProject,
  type SwapShot,
} from "@/lib/catalog/swap-studio";

// Character Swap Studio's workbench: where the address says it was, and unsaved shot changes.

const rand = () => 0.5;
const shot = (id: string, start: number, end: number): SwapShot => ({ ...newShot(start, end, DEFAULT_SETTINGS, true, rand), id, mode: "generate" });

function clipOf(id: string, over: Partial<SwapClip> = {}): SwapClip {
  return {
    id,
    name: id,
    source: { url: `/api/files/uploads/x/${id}.mp4`, name: `${id}.mp4`, duration: 10, fps: 24, width: 1280, height: 720, hasAudio: true },
    normalized: null,
    frames: 240,
    cuts: [120],
    detected: null,
    cutsReviewed: true,
    shots: [shot(`${id}-s1`, 0, 120), shot(`${id}-s2`, 120, 240)],
    transcript: null,
    review: "pending",
    reviewNotes: "",
    assembly: null,
    ...over,
  };
}

const projectOf = (clips: SwapClip[]): SwapProject => ({ id: "p1", name: "Demo", engine: "cloud", character: { image: null, description: "" }, defaults: { ...DEFAULT_SETTINGS }, clips, createdAt: 0, updatedAt: 0, revision: 1 });

describe("swapPlace", () => {
  const p = projectOf([clipOf("a"), clipOf("b")]);

  it("reads the clip, stage and shot from the address", () => {
    expect(swapPlace("?clip=b&stage=segments&shot=b-s2", p)).toEqual({ clipId: "b", stage: "segments", shotId: "b-s2" });
    expect(swapPlace(new URLSearchParams("stage=review"), p)).toEqual({ clipId: "a", stage: "review", shotId: null });
  });

  it("falls back: an unknown stage is Shots, a clip that's gone is the first, another clip's shot is none", () => {
    expect(swapPlace("?stage=nope", p).stage).toBe("shots");
    expect(swapPlace("?stage=__proto__", p).stage).toBe("shots");
    expect(swapPlace("?clip=gone&stage=who", p)).toEqual({ clipId: "a", stage: "who", shotId: null });
    expect(swapPlace("?clip=a&shot=b-s1", p).shotId).toBeNull();
    expect(swapPlace("", p)).toEqual({ clipId: "a", stage: "shots", shotId: null });
  });

  it("a project without clips has no clip or shot", () => {
    expect(swapPlace("?clip=a&stage=words&shot=a-s1", projectOf([]))).toEqual({ clipId: null, stage: "words", shotId: null });
  });

  it("writes Shots and a stage's own shot as no param", () => {
    expect(swapPlaceParams({ clipId: "b", stage: "segments", shotId: "b-s2" })).toEqual({ clip: "b", stage: "segments", shot: "b-s2" });
    expect(swapPlaceParams({ clipId: null, stage: "shots", shotId: null })).toEqual({ clip: null, stage: null, shot: null });
  });

  it("names the next stage, none after Assemble", () => {
    expect(nextStage("shots")?.label).toBe("Words");
    expect(nextStage("review")?.id).toBe("assemble");
    expect(nextStage("assemble")).toBeNull();
  });
});

describe("unsaved shot changes", () => {
  const clip = clipOf("a");

  it("keeps a clip's changes over the cuts they were made on", () => {
    const d = withCutDraft({}, clip, { cuts: [60, 120], modes: {} });
    expect(cutDraftFor(d, clip)).toEqual({ base: [120], cuts: [60, 120], modes: {} });
    // Saved since (the cuts moved): the old changes no longer apply.
    expect(cutDraftFor(d, { ...clip, cuts: [60, 120] })).toBeNull();
    expect(cutDraftFor(d, clipOf("b"))).toBeNull();
  });

  it("nothing changed takes the clip's entry out, and other clips' stay", () => {
    const two = withCutDraft(withCutDraft({}, clip, { cuts: null, modes: { "0-120": "preserve" } }), clipOf("b"), { cuts: [30, 120], modes: {} });
    expect(Object.keys(two)).toEqual(["a", "b"]);
    expect(Object.keys(withCutDraft(two, clip, { cuts: null, modes: {} }))).toEqual(["b"]);
    expect(Object.keys(withCutDraft(two, clip, null))).toEqual(["b"]);
  });

  it("reads kept changes and drops what it can't trust", () => {
    expect(keptCutDrafts(null)).toBeNull();
    expect(keptCutDrafts("x")).toBeNull();
    expect(keptCutDrafts([1, 2])).toBeNull();
    expect(keptCutDrafts({ a: { base: [120], cuts: [60, 120], modes: { "0-60": "preserve", bad: "preserve", "60-120": "other" } } })).toEqual({
      a: { base: [120], cuts: [60, 120], modes: { "0-60": "preserve" } },
    });
    expect(keptCutDrafts({ a: { base: "120", cuts: [60] }, b: { base: [120], cuts: [1.5] }, c: { base: [], cuts: null, modes: {} } })).toBeNull();
    expect(keptCutDrafts({ a: { base: [], cuts: [], modes: {} } })).toEqual({ a: { base: [], cuts: [], modes: {} } });
  });
});

