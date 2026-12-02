import { describe, expect, it } from "vitest";
import type { Generation, Operation } from "@/lib/catalog/types";
import { compareSource } from "@/lib/compare-source";

const run = (op: Operation, inputs: Generation["request"]["inputs"], params: Generation["request"]["params"] = {}) =>
  ({ op, request: { feature: "x", modelId: "m", inputs, params } }) as Pick<Generation, "op" | "request">;
const clip = { kind: "video" as const };
const picture = { kind: "image" as const };

describe("compareSource", () => {
  it("compares a clip changed from the clip it was given", () => {
    for (const op of ["upscale-video", "restore-video", "face-fix-video", "relight-video", "v2v", "remove-object", "reframe"] as Operation[])
      expect(compareSource(run(op, { video: "/a.mp4" }), clip)).toEqual({ url: "/a.mp4", start: 0 });
    expect(compareSource(run("v2v", { videos: ["/b.mp4"] }), clip)?.url).toBe("/b.mp4");
  });

  it("keeps a run on a part of a clip in step with that part", () => {
    expect(compareSource(run("remove-object", { video: "/a.mp4" }, { startTime: 2.5 }), clip)).toEqual({ url: "/a.mp4", start: 2.5 });
  });

  it("leaves out clips that only guide the run, go on from it, or change its lips", () => {
    for (const op of ["extend", "motion-transfer", "lipsync", "dub", "ref2v", "insert-moment", "group-swap", "mux", "trim", "t2v", "i2v"] as Operation[])
      expect(compareSource(run(op, { video: "/a.mp4", videos: ["/b.mp4"], images: ["/c.png"] }), clip)).toBeUndefined();
  });

  it("compares a picture changed from the picture it was given, not one made from references", () => {
    for (const op of ["edit", "inpaint", "outpaint", "upscale-image", "bg-remove", "watermark-remove"] as Operation[])
      expect(compareSource(run(op, { images: ["/a.png"] }), picture)?.url).toBe("/a.png");
    for (const op of ["t2i", "picture-frame", "frame", "camera-path"] as Operation[]) expect(compareSource(run(op, { images: ["/a.png"] }), picture)).toBeUndefined();
    expect(compareSource(run("edit", {}), picture)).toBeUndefined();
  });
});
