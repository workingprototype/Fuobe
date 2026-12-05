import { describe, expect, it } from "vitest";
import { undoableClip, type SourceClip } from "@/components/shorts/use-source-clip";

const uploaded: SourceClip = {
  name: "walk.mp4",
  size: 4_200_000,
  preview: "blob:http://localhost/1",
  url: "/api/files/abc.mp4",
  progress: 1,
  uploading: false,
  info: { duration: 8, fps: 24, width: 1920, height: 1080, hasAudio: true },
  browserDuration: 8.01,
};

describe("undoableClip", () => {
  it("offers nothing without a clip", () => {
    expect(undoableClip(null)).toBeNull();
  });

  it("offers no Undo for a clip still uploading, a failed one, or one kept in this browser only", () => {
    expect(undoableClip({ ...uploaded, url: undefined, uploading: true, progress: 0.4 })).toBeNull();
    expect(undoableClip({ ...uploaded, uploading: true })).toBeNull();
    expect(undoableClip({ ...uploaded, url: undefined, uploading: false, error: "That upload didn't finish" })).toBeNull();
    expect(undoableClip({ ...uploaded, url: undefined, held: "held-1" })).toBeNull();
  });

  it("brings an uploaded clip back on its uploaded copy, with what was read of it", () => {
    const back = undoableClip(uploaded)!;
    expect(back.preview).toBe("/api/files/abc.mp4");
    expect(back.url).toBe("/api/files/abc.mp4");
    expect(back.uploading).toBe(false);
    expect(back.info).toEqual(uploaded.info);
    expect(back.browserDuration).toBe(8.01);
    expect(back.name).toBe("walk.mp4");
  });

  it("brings back a clip handed over from the Library as it was", () => {
    const adopted: SourceClip = { name: "abc.mp4", size: 0, preview: "/api/files/abc.mp4", url: "/api/files/abc.mp4", progress: 1, uploading: false, info: {} };
    expect(undoableClip(adopted)).toEqual(adopted);
  });
});
