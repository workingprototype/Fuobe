import { afterEach, describe, expect, it } from "vitest";
import { GENJUTSU_MODES } from "@/lib/catalog/genjutsu";
import { CHARACTER_SWAP } from "@/lib/catalog/character-swap";
import { advancedContents, characterChanged, finishChanged, GENJUTSU_DRAFT_PATH, groupChanged, pictureChanged, readForm, savedClip, sceneChanged, type GenjutsuDraft } from "@/lib/genjutsu-form";
import { readDraft, saveDraft, savedHeldIds } from "@/lib/guest-draft";

const MODES = GENJUTSU_MODES.map((m) => m.id);

describe("Genjutsu's kept form", () => {
  it("reads back what is still this form's and drops the rest", () => {
    const f = readForm(
      {
        mode: "character",
        prompts: { character: "she smiles" },
        subject: "the red car",
        tier: "high",
        seed: "42",
        seedFor: "swap",
        longPart: true,
        action: "background",
        soundAsked: "music-effects",
        range: { startTime: 1, endTime: 6 },
        customRefs: ["/api/files/a.png", "blob:x", 3],
        lookChoice: "custom",
      },
      MODES,
    );
    expect(f).toMatchObject({ mode: "character", prompts: { character: "she smiles" }, subject: "the red car", tier: "high", seed: "42", seedFor: "swap", longPart: true, action: "background", soundAsked: "music-effects", range: { startTime: 1, endTime: 6 }, customRefs: ["/api/files/a.png"], lookChoice: "custom" });
  });

  it("leaves out a mode that isn't there, a wrong tier, an empty part and anything that isn't an object", () => {
    expect(readForm({ mode: "nope", tier: "max", action: "fly", range: { startTime: 5, endTime: 5 }, seedFor: "nope" }, MODES)).toEqual({});
    expect(readForm(null, MODES)).toEqual({});
    expect(readForm("x", MODES)).toEqual({});
    expect(readForm([], MODES)).toEqual({});
  });

  it("brings back an uploaded clip by its address, or a kept one by its id, and nothing else", () => {
    expect(savedClip({ ref: "/api/files/uploads/a.mp4", name: "a.mp4" })).toEqual({ ref: "/api/files/uploads/a.mp4", preview: "/api/files/uploads/a.mp4", kind: "video", name: "a.mp4" });
    expect(savedClip({ ref: "", held: "k1", name: "b.mov" })).toEqual({ ref: "", preview: "", kind: "video", name: "b.mov", held: "k1" });
    expect(savedClip({ ref: "blob:http://x/1" })).toBeNull();
    expect(savedClip({ ref: "https://elsewhere/a.mp4" })).toBeNull();
    expect(savedClip(null)).toBeNull();
  });
});

describe("a guest's kept clip stays kept", () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: Storage };
  afterEach(() => {
    store.clear();
    delete g.sessionStorage;
  });

  it("the saved form names its kept clip and pictures, so a studio page's sweep leaves them", () => {
    g.sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
    } as Storage;
    saveDraft(GENJUTSU_DRAFT_PATH, {
      slots: { clip: { ref: "", preview: "blob:x", kind: "video", name: "a.mp4", held: "clip1" } },
      refs: [
        { id: "r1", ref: "/placeholder.png", preview: "blob:y", kind: "image", held: "pic1" },
        { id: "r2", ref: "/api/files/b.png", preview: "/api/files/b.png", kind: "image" },
        { id: "r3", ref: "/api/files/c.png", preview: "blob:z", kind: "image", uploading: true },
      ],
      form: { mode: "character" },
    });
    expect([...savedHeldIds()].sort()).toEqual(["clip1", "pic1"]);
    const back = readDraft<GenjutsuDraft>(GENJUTSU_DRAFT_PATH)!;
    // A kept file's page address dies with the page; an upload that hadn't finished isn't kept.
    expect(back.slots.clip).toMatchObject({ held: "clip1", preview: "" });
    expect(back.refs.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(back.form.mode).toBe("character");
  });
});

describe("Advanced", () => {
  it("names what is inside, the first word capitalised", () => {
    expect(advancedContents({ model: true, quality: false, resolution: true, extra: null, seed: false, sound: true })).toEqual(["Model", "resolution", "sound"]);
    expect(advancedContents({ model: true, quality: true, resolution: false, extra: "character", seed: true, sound: true })).toEqual(["Model", "quality", "speech", "seed", "sound"]);
    expect(advancedContents({ model: false, quality: false, resolution: false, extra: "scene", seed: true, sound: false })).toEqual(["Edge", "motion detail", "seed"]);
    expect(advancedContents({ model: false, quality: false, resolution: false, extra: "reshoot", seed: false, sound: false })).toEqual([]);
  });

  it("counts Character swap's settings that differ from their defaults (the GPU's own only on the GPU)", () => {
    expect(characterChanged({}, true)).toBe(0);
    expect(characterChanged({ description: "x", who: "leftmost", subject: "y" }, true)).toBe(0);
    expect(characterChanged({ anchor: false, speech: "none", dialogue: " hi ", lora: "v1" }, false)).toBe(4);
    expect(characterChanged({ dialogue: "  " }, false)).toBe(0);
    const gpu = { audioGuide: false, useMask: false, maskGrow: CHARACTER_SWAP.maskGrow + 8, windowFrames: 81, historyFrames: 9 };
    expect(characterChanged(gpu, true)).toBe(5);
    expect(characterChanged(gpu, false)).toBe(0);
    expect(characterChanged({ maskGrow: CHARACTER_SWAP.maskGrow }, true)).toBe(0);
  });

  it("counts the Openjutsu modes' settings that differ from their defaults", () => {
    expect(groupChanged({})).toBe(0);
    expect(groupChanged({ edge: "normal", mouthsFollowSound: true })).toBe(0);
    expect(groupChanged({ hats: true, mouthsFollowSound: false, edge: "loose", motionDetail: 768 })).toBe(4);
    expect(sceneChanged({ action: "change" })).toBe(0);
    expect(sceneChanged({ action: "change", edge: "tight", motionDetail: 768 })).toBe(2);
    expect(pictureChanged({})).toBe(0);
    expect(pictureChanged({ renderer: "solar" })).toBe(0);
    expect(pictureChanged({ renderer: "h3", motionDetail: 512 })).toBe(2);
    expect(finishChanged({ tool: "faces" })).toBe(0);
    expect(finishChanged({ tool: "faces", chunkSeconds: 6.5 })).toBe(0);
    expect(finishChanged({ tool: "faces", chunkSeconds: 4 })).toBe(1);
    expect(finishChanged({ tool: "colours", chunkSeconds: 4 })).toBe(0);
  });
});
