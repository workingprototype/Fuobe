import { describe, expect, it } from "vitest";
import { HI3D_DEFAULT } from "@/lib/av/hi3d";
import { model3dAdvancedChanged } from "@/lib/av/model3d";

describe("Image to 3D's Advanced: N changed", () => {
  it("counts Refine detail picked and Trim spikes on; both start off", () => {
    expect(model3dAdvancedChanged({ refine: null, trim: false })).toBe(0);
    expect(model3dAdvancedChanged({ refine: HI3D_DEFAULT, trim: false })).toBe(1);
    expect(model3dAdvancedChanged({ refine: null, trim: true })).toBe(1);
    expect(model3dAdvancedChanged({ refine: HI3D_DEFAULT, trim: true })).toBe(2);
  });
});
