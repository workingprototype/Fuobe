import { describe, expect, it } from "vitest";
import { wrongKindMessage } from "@/components/studio/media-slot";
import { droppedResult, fileNameOf, wrongKindsMessage } from "@/lib/media-drop";

describe("the shared drop zone", () => {
  it("names a file by the last part of its address", () => {
    expect(fileNameOf("/api/files/ab/clip%201.mp4")).toBe("clip 1.mp4");
    expect(fileNameOf("/api/files/ab/photo.png?v=2#x")).toBe("photo.png");
    expect(fileNameOf("/api/files/ab/%E0%A4%A.png")).toBe("%E0%A4%A.png");
    expect(fileNameOf("/api/files/")).toBeUndefined();
  });

  it("says what it takes when given another kind", () => {
    expect(wrongKindsMessage(["audio", "video"])).toBe("Audio or video only — drop a sound file or a clip here");
    expect(wrongKindsMessage(["image", "video", "audio"])).toBe("Image, video or audio only — drop a photo, a clip or a sound file here");
    for (const k of ["image", "video", "audio"] as const) expect(wrongKindsMessage([k])).toBe(wrongKindMessage(k));
  });

  it("attaches a dragged result by its address, when it is a kind it takes", () => {
    expect(droppedResult({ url: "/api/files/a/b.mp4", kind: "video" }, ["audio", "video"])).toEqual({
      ref: "/api/files/a/b.mp4",
      preview: "/api/files/a/b.mp4",
      kind: "video",
      name: "b.mp4",
      source: "generation",
    });
    expect(droppedResult({ url: "/api/files/a/b.png", kind: "image" }, ["video"])).toBe("wrong");
    expect(droppedResult(null, ["video"])).toBeNull();
  });
});
