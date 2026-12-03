import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GENJUTSU_MODES } from "@/lib/catalog/genjutsu";
import { CHARACTER_SWAP } from "@/lib/catalog/character-swap";
import { advancedContents, characterChanged, draftViewer, finishChanged, GENJUTSU_DRAFT_PATH, groupChanged, lookSlots, pictureChanged, readForm, restorePlan, savedClip, savedLooks, savedPicture, sceneChanged, type GenjutsuDraft } from "@/lib/genjutsu-form";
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
        lookChoice: "custom",
      },
      MODES,
    );
    expect(f).toMatchObject({ mode: "character", prompts: { character: "she smiles" }, subject: "the red car", tier: "high", seed: "42", seedFor: "swap", longPart: true, action: "background", soundAsked: "music-effects", range: { startTime: 1, endTime: 6 }, lookChoice: "custom" });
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

  it("brings back a kept or uploaded picture, never a stand-in, and a look's pictures in their order", () => {
    expect(savedPicture({ id: "r1", ref: "/api/files/placeholder.png", preview: "", kind: "image", held: "k1" })).toEqual({ id: "r1", ref: "/api/files/placeholder.png", preview: "", kind: "image", held: "k1" });
    expect(savedPicture({ ref: "/api/files/placeholder.png", preview: "x", kind: "image" })).toBeNull();
    expect(savedPicture({ ref: "blob:x", kind: "image" })).toBeNull();
    expect(savedPicture({ id: "r2", ref: "/api/files/b.png", kind: "image" })).toEqual({ id: "r2", ref: "/api/files/b.png", preview: "/api/files/b.png", kind: "image" });
    const a = { id: "a", ref: "/api/files/a.png", preview: "/api/files/a.png", kind: "image" as const };
    const b = { id: "b", ref: "/api/files/placeholder.png", preview: "", kind: "image" as const, held: "kb" };
    const slots = { clip: null, ...lookSlots([a, b, a, a, a, a, a, a, a, a, { ...a, id: "z" }]) };
    expect(savedLooks(slots).map((v) => v.id)).toEqual(["a", "b", "a", "a", "a", "a", "a", "a", "a", "a", "z"]);
    expect(savedLooks({ clip: a })).toEqual([]);
  });
});

describe("whose kept form it is, and what a link changes", () => {
  const MODES_ = MODES;
  const clipUp = { ref: "/api/files/uploads/a.mp4", preview: "/api/files/uploads/a.mp4", kind: "video" as const, name: "a.mp4" };
  const pic = { id: "r1", ref: "/api/files/b.png", preview: "/api/files/b.png", kind: "image" as const };
  const look = { id: "l1", ref: "/api/files/placeholder.png", preview: "", kind: "image" as const, held: "kl" };
  const kept = (who?: string): Partial<GenjutsuDraft> => ({
    who,
    slots: { clip: clipUp, ...lookSlots([look]) },
    refs: [pic],
    form: { mode: "character", prompts: { character: "she smiles" }, finish: { tool: "faces" }, range: { startTime: 1, endTime: 6 } } as GenjutsuDraft["form"],
  });
  const at = (q = "") => new URLSearchParams(q);

  it("tells guests, the owner and each account apart, once known", () => {
    expect(draftViewer(false, "guest", undefined)).toBeUndefined();
    expect(draftViewer(true, "guest", undefined)).toBe("guest");
    expect(draftViewer(true, undefined, undefined)).toBe("owner");
    expect(draftViewer(true, "account", undefined)).toBeUndefined();
    const a = draftViewer(true, "account", "a@example.com");
    expect(a).toMatch(/^a:/);
    expect(a).not.toContain("example");
    expect(draftViewer(true, "account", " A@Example.com ")).toBe(a);
    expect(draftViewer(true, "account", "b@example.com")).not.toBe(a);
  });

  it("comes back only to whom it is for; a guest's goes with them into their new account", () => {
    const a = draftViewer(true, "account", "a@example.com")!;
    const b = draftViewer(true, "account", "b@example.com")!;
    expect(restorePlan(kept(a), at(), a, MODES_)).not.toBeNull();
    expect(restorePlan(kept(a), at(), b, MODES_)).toBeNull();
    expect(restorePlan(kept(a), at(), "guest", MODES_)).toBeNull();
    expect(restorePlan(kept("owner"), at(), a, MODES_)).toBeNull();
    expect(restorePlan(kept("guest"), at(), "guest", MODES_)).not.toBeNull();
    expect(restorePlan(kept("guest"), at(), a, MODES_)).not.toBeNull();
    expect(restorePlan(kept(undefined), at(), "guest", MODES_)).toBeNull();
    expect(restorePlan(null, at(), "guest", MODES_)).toBeNull();
  });

  it("brings back everything when the link has nothing of its own", () => {
    const p = restorePlan(kept("guest"), at(), "guest", MODES_)!;
    expect(p.form).toMatchObject({ mode: "character", prompts: { character: "she smiles" }, finish: { tool: "faces" }, range: { startTime: 1, endTime: 6 } });
    expect(p.clip).toEqual(clipUp);
    expect(p.refs).toEqual([pic]);
    expect(p.looks.map((v) => v.held)).toEqual(["kl"]);
  });

  it("a link's own values win over the kept ones", () => {
    const p = (q: string) => restorePlan(kept("guest"), at(q), "guest", MODES_)!;
    expect(p("mode=swap").form.mode).toBeUndefined();
    expect(p("example=x").form.mode).toBeUndefined();
    expect(p("tool=colours").form.finish).toBeUndefined();
    const v = p("video=/api/files/uploads/b.mp4");
    expect(v.clip).toBeNull();
    expect(v.form.range).toBeUndefined();
    expect(v.refs).toEqual([pic]);
    expect(p("image=/api/files/c.png").refs).toEqual([]);
    const s = p("setup=abc");
    expect(s.form).toEqual({});
    expect(s.refs).toEqual([]);
    expect(s.looks).toEqual([]);
    expect(s.clip).toEqual(clipUp);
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
      slots: { clip: { ref: "", preview: "blob:x", kind: "video", name: "a.mp4", held: "clip1" }, "look:0": { id: "l1", ref: "/api/files/placeholder.png", preview: "blob:w", kind: "image", held: "look1" } },
      refs: [
        { id: "r1", ref: "/placeholder.png", preview: "blob:y", kind: "image", held: "pic1" },
        { id: "r2", ref: "/api/files/b.png", preview: "/api/files/b.png", kind: "image" },
        { id: "r3", ref: "/api/files/c.png", preview: "blob:z", kind: "image", uploading: true },
      ],
      form: { mode: "character" },
    });
    expect([...savedHeldIds()].sort()).toEqual(["clip1", "look1", "pic1"]);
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
    expect(advancedContents({ model: true, quality: true, resolution: false, extra: "character", seed: true, sound: true })).toEqual(["Model", "quality", "speech", "swap style", "seed", "sound"]);
    expect(advancedContents({ model: true, quality: true, resolution: false, extra: "character", anchor: true, open: true, seed: true, sound: true })).toEqual(["Model", "quality", "first frame", "speech", "swap style", "mask", "windows", "seed", "sound"]);
    expect(advancedContents({ model: true, quality: false, resolution: true, extra: "group", seed: true, sound: true })).toEqual(["Model", "resolution", "hats", "mouths", "edge", "motion detail", "seed", "sound"]);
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

describe("a guest's pictures in Genjutsu", () => {
  const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
  it("are kept in the browser like the clip, never uploaded before sign-up", () => {
    const studio = read("src/components/genjutsu/genjutsu-studio.tsx");
    expect(studio).toContain('fileToListOrHold(f, setRefs, "image", guestHolds)');
    expect(studio).toContain('holdInList(f, setRefs, "image", r)');
    expect(studio).not.toContain("fileToList(f, setRefs");
    const look = read("src/components/genjutsu/look-picker.tsx");
    expect(look).toContain("useContext(HoldFilesCtx)");
    expect(look).toContain('fileToListOrHold(f, onCustom, "image", hold)');
  });
});
