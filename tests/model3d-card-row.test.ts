import { describe, expect, it } from "vitest";
import { modelCardRow, type ModelCardAction } from "@/lib/av/model3d";

describe("Image to 3D result card: the row and More", () => {
  it("a .glb with every action: the download, the turntable and Animate the spin in the row, the rest under More", () => {
    const all: ModelCardAction[] = ["glb", "format:fbx", "format:obj", "still", "turntable", "rig", "refine", "print", "retexture", "film", "spin"];
    expect(modelCardRow(all)).toEqual({
      row: ["glb", "turntable", "spin"],
      more: ["format:fbx", "format:obj", "still", "rig", "refine", "print", "retexture", "film"],
    });
  });

  it("one action alone under More joins the row, in its place", () => {
    expect(modelCardRow(["glb", "format:fbx", "turntable", "spin"])).toEqual({ row: ["glb", "format:fbx", "turntable", "spin"], more: [] });
    expect(modelCardRow(["glb", "turntable", "print"])).toEqual({ row: ["glb", "turntable", "print"], more: [] });
    expect(modelCardRow(["glb"])).toEqual({ row: ["glb"], more: [] });
    expect(modelCardRow([])).toEqual({ row: [], more: [] });
  });

  it("an action running now stays in the row", () => {
    const present: ModelCardAction[] = ["glb", "turntable", "rig", "print", "film", "spin"];
    expect(modelCardRow(present, ["film"])).toEqual({ row: ["glb", "turntable", "film", "spin"], more: ["rig", "print"] });
    expect(modelCardRow(present)).toEqual({ row: ["glb", "turntable", "spin"], more: ["rig", "print", "film"] });
  });

  it("a splat keeps both its downloads in the row", () => {
    expect(modelCardRow(["glb", "splat", "format:points", "turntable", "angle", "film", "spin"])).toEqual({
      row: ["glb", "splat", "turntable", "spin"],
      more: ["format:points", "angle", "film"],
    });
    expect(modelCardRow(["splat", "angle", "spin"])).toEqual({ row: ["splat", "angle", "spin"], more: [] });
  });
});
