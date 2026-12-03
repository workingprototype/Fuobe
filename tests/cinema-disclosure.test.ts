import { describe, expect, it } from "vitest";
import { BLOCKOUT, EXAMPLE_SCENE, duplicatePrim, removePrim } from "@/lib/blockout";
import { builderEditKey } from "@/lib/blockout-staging";
import { change, redo, startHistory, undo } from "@/lib/history";
import type { DirectorSettings } from "@/lib/catalog/cinema";
import { directorMoreSet, settingsLine } from "@/components/cinema/draft";
import { blockoutAdvancedChanged, keptBlockout, readBlockout } from "@/components/cinema/blockout-draft";
import type { BlockoutDraft } from "@/components/cinema/blockout-panel";

/** Cinema's prompt bar and Blockout to film: the Settings chip, "Director · N more", Advanced, the kept draft, the builder's edit keys. */

const base = (): BlockoutDraft => ({
  source: null,
  scene: null,
  beats: [],
  refs: [],
  style: "",
  sounds: "",
  avoid: "",
  constraints: "",
  modelId: "seedance-2-5",
  audio: true,
  prompt: null,
});
const MODELS = ["seedance-2-5", "minimax-h3-max-3d"];

describe("settingsLine", () => {
  it("names the settings in order, leaving out what is at its default", () => {
    expect(settingsLine({ aspect: "16:9", seconds: 5, resolution: "720p" })).toBe("16:9 · 5s · 720p");
    expect(settingsLine({ aspect: "9:16", seconds: null, resolution: "1080p", batch: 1 })).toBe("9:16 · 1080p");
  });
  it("adds the batch, Multi-shot and Silent when they are set", () => {
    expect(settingsLine({ aspect: "21:9", seconds: 10, resolution: "4K", batch: 4, multiShot: true, silent: true })).toBe("21:9 · 10s · 4K · ×4 · Multi-shot · Silent");
  });
});

describe("directorMoreSet", () => {
  it("counts palette, lighting and emotions, and nothing else", () => {
    expect(directorMoreSet({} as DirectorSettings)).toBe(0);
    expect(directorMoreSet({ genre: "noir", camera: "arri" } as unknown as DirectorSettings)).toBe(0);
    expect(directorMoreSet({ palette: { id: "teal" }, lighting: { id: "low-key" }, emotions: { a: { id: "fear" } } } as unknown as DirectorSettings)).toBe(3);
    expect(directorMoreSet({ palette: null, emotions: {} } as unknown as DirectorSettings)).toBe(0);
  });
});

describe("blockoutAdvancedChanged", () => {
  it("is 0 for a fresh draft at the model's own quality", () => {
    expect(blockoutAdvancedChanged(base(), { resolution: "720p", defaultResolution: "720p", sound: true })).toBe(0);
  });
  it("counts each field with words, another quality and Sound off", () => {
    const d = { ...base(), style: "Low-key horror", avoid: "  ", constraints: "No looks to camera", resolution: "1080p", audio: false };
    expect(blockoutAdvancedChanged(d, { resolution: "1080p", defaultResolution: "720p", sound: true })).toBe(4);
    expect(blockoutAdvancedChanged(d, { resolution: "1080p", defaultResolution: "720p", sound: false })).toBe(3);
  });
});

describe("keptBlockout and readBlockout", () => {
  it("keeps nothing for an untouched draft", () => {
    expect(keptBlockout(base())).toBeNull();
  });
  it("keeps another model, a picked Quality or Sound off on its own", () => {
    expect(keptBlockout({ ...base(), modelId: "minimax-h3-max-3d" })?.modelId).toBe("minimax-h3-max-3d");
    expect(keptBlockout({ ...base(), resolution: "1080p" })?.resolution).toBe("1080p");
    expect(keptBlockout({ ...base(), audio: false })?.audio).toBe(false);
  });
  it("keeps the builder's scene and words, and reads them back", () => {
    const d = { ...base(), scene: structuredClone(EXAMPLE_SCENE), style: "Cold torchlight" };
    const kept = keptBlockout(d)!;
    const back = readBlockout(JSON.parse(JSON.stringify(kept)), base(), MODELS);
    expect(back.scene?.prims.length).toBe(EXAMPLE_SCENE.prims.length);
    expect(back.style).toBe("Cold torchlight");
  });
  it("leaves out a still that is still uploading and any address that isn't a served file", () => {
    const d = {
      ...base(),
      refs: [
        { id: "a", url: "/api/files/a.png", role: "interior" as const },
        { id: "b", url: "blob:x", role: "prop" as const, uploading: true },
      ],
    };
    expect(keptBlockout(d)!.refs.map((r) => r.id)).toEqual(["a"]);
    const back = readBlockout({ refs: [{ id: "c", url: "https://elsewhere/x.png", role: "prop" }, { id: "a", url: "/api/files/a.png", role: "nope" }] }, base(), MODELS);
    expect(back.refs).toEqual([{ id: "a", url: "/api/files/a.png", role: "location" }]);
  });
  it("falls back to the fresh draft for junk and an unknown model", () => {
    expect(readBlockout("junk", base(), MODELS)).toEqual(base());
    const back = readBlockout({ modelId: "gone", resolution: "4K", audio: false }, base(), MODELS);
    expect(back.modelId).toBe("seedance-2-5");
    expect(back.resolution).toBeUndefined();
    expect(back.audio).toBe(false);
  });
});

describe("builderEditKey", () => {
  const k = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => builderEditKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  it("reads undo and redo on both keyboards", () => {
    expect(k("z", { ctrlKey: true })).toBe("undo");
    expect(k("z", { metaKey: true })).toBe("undo");
    expect(k("Z", { ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(k("z", { metaKey: true, shiftKey: true })).toBe("redo");
    expect(k("y", { ctrlKey: true })).toBe("redo");
    expect(k("y", { metaKey: true })).toBeNull();
  });
  it("reads Delete, Backspace and Ctrl/⌘ D", () => {
    expect(k("Delete")).toBe("remove");
    expect(k("Backspace")).toBe("remove");
    expect(k("d", { ctrlKey: true })).toBe("duplicate");
    expect(k("d", { metaKey: true })).toBe("duplicate");
  });
  it("leaves other keys alone", () => {
    expect(k("z")).toBeNull();
    expect(k("d")).toBeNull();
    expect(k("z", { ctrlKey: true, altKey: true })).toBeNull();
    expect(k("Delete", { shiftKey: true })).toBeNull();
    expect(k("D", { ctrlKey: true, shiftKey: true })).toBeNull();
  });
});

describe("duplicatePrim and removePrim", () => {
  const scene = structuredClone(EXAMPLE_SCENE);
  const moving = scene.prims.find((p) => p.keys?.length)!;

  it("puts a copy right after the piece, half a metre to its side, with its moves", () => {
    const out = duplicatePrim(scene, moving.id)!;
    const i = out.scene.prims.findIndex((p) => p.id === moving.id);
    const copy = out.scene.prims[i + 1];
    expect(copy.id).toBe(out.id);
    expect(copy.id).not.toBe(moving.id);
    expect(copy.name).toBe(`${moving.name} copy`);
    expect(copy.position[0]).toBeCloseTo(moving.position[0] + 0.5);
    expect(copy.keys?.[0].position[0]).toBeCloseTo(moving.keys![0].position[0] + 0.5);
    expect(scene.prims).toHaveLength(EXAMPLE_SCENE.prims.length);
  });
  it("is null for a missing piece or a full set", () => {
    expect(duplicatePrim(scene, "nope")).toBeNull();
    const full = { ...scene, prims: Array.from({ length: BLOCKOUT.maxPrims }, (_, i) => ({ ...moving, id: `p${i}` })) };
    expect(duplicatePrim(full, "p0")).toBeNull();
  });
  it("removes a piece, and an undo brings it back", () => {
    let h = startHistory(scene);
    h = change(h, removePrim(h.present, moving.id));
    expect(h.present.prims.some((p) => p.id === moving.id)).toBe(false);
    h = undo(h);
    expect(h.present.prims.some((p) => p.id === moving.id)).toBe(true);
    h = redo(h);
    expect(h.present.prims.some((p) => p.id === moving.id)).toBe(false);
    expect(removePrim(scene, "nope")).toBe(scene);
  });
});
