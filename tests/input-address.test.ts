import { describe, expect, it } from "vitest";
import { inputParams, storedInput, withParams } from "@/lib/input-address";

describe("a tool's input in its address", () => {
  it("keeps only stored files that have finished uploading", () => {
    expect(storedInput({ ref: "/api/files/a.png" })).toBe("/api/files/a.png");
    expect(storedInput({ ref: "/api/files/a.png", uploading: true })).toBeNull();
    expect(storedInput({ ref: "blob:http://x/1" })).toBeNull();
    expect(storedInput({ ref: "" })).toBeNull();
    expect(storedInput({ ref: "https://elsewhere.test/api/files/a.png" })).toBeNull();
    expect(storedInput(null)).toBeNull();
  });

  it("sets the param of the input's kind and takes the tool's others out", () => {
    const params = { audio: "audio", video: "video" };
    expect(inputParams(params, { url: "/api/files/a.mp4", kind: "video" })).toEqual({ audio: null, video: "/api/files/a.mp4" });
    expect(inputParams(params, null)).toEqual({ audio: null, video: null });
    expect(inputParams({ image: "photo" }, { url: "/api/files/a.png", kind: "image" })).toEqual({ photo: "/api/files/a.png" });
    expect(inputParams({ image: "image" }, { url: "/api/files/a.mp4", kind: "video" })).toEqual({ image: null });
  });

  it("changes the address only when a param changes, keeping the rest", () => {
    const at = "https://x.test/apps/recolor?from=library&image=%2Fapi%2Ffiles%2Fa.png#top";
    expect(withParams(at, { image: "/api/files/a.png" })).toBeNull();
    expect(withParams(at, { video: null })).toBeNull();
    expect(withParams(at, { image: "/api/files/b.png" })).toBe("/apps/recolor?from=library&image=%2Fapi%2Ffiles%2Fb.png#top");
    expect(withParams(at, { image: null })).toBe("/apps/recolor?from=library#top");
    expect(withParams("https://x.test/audio/loop", { audio: "/api/files/c.wav" })).toBe("/audio/loop?audio=%2Fapi%2Ffiles%2Fc.wav");
  });
});
