import { describe, expect, it } from "vitest";
import { inputParams, rememberedParams, storedInput, withoutInputs, withParams } from "@/lib/input-address";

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

  it("leaves an input taken from the address as it was in place, even when it is not a stored file", () => {
    const params = { image: "photo" };
    const at = new URLSearchParams("video=%2Fapi%2Ffiles%2Fv.mp4&photo=%2Fsamples%2Fface.jpg");
    // The face handed over is a sample picture: kept, so a reload opens on the same face.
    expect(rememberedParams(params, { url: null, ref: "/samples/face.jpg", kind: "image" }, at)).toBeNull();
    // Another face picked here: written in its place; one still uploading takes the old one out.
    expect(rememberedParams(params, { url: "/api/files/b.png", ref: "/api/files/b.png", kind: "image" }, at)).toEqual({ photo: "/api/files/b.png" });
    expect(rememberedParams(params, { url: null, ref: "blob:x/1", kind: "image" }, at)).toEqual({ photo: null });
    // Removed: taken out.
    expect(rememberedParams(params, null, at)).toEqual({ photo: null });
  });
});

describe("the address after signing out", () => {
  it("drops every param that hands a tool its input or names a stored file, and the hash", () => {
    expect(withoutInputs("https://x.test/body-double?image=%2Fapi%2Ffiles%2Fa.png&tab=photo#top")).toBe("/body-double?tab=photo");
    expect(withoutInputs("/apps/app-relight?image=%2Fapi%2Ffiles%2Fa.png&gen=g1")).toBe("/apps/app-relight");
    expect(withoutInputs("/audio/split?preset=clean-dialogue&audio=%2Fapi%2Ffiles%2Fa.wav")).toBe("/audio/split");
    expect(withoutInputs("/apps/app-fix-faces?video=%2Fapi%2Ffiles%2Fv.mp4&photo=%2Fsamples%2Fface.jpg")).toBe("/apps/app-fix-faces");
    expect(withoutInputs("/login?next=%2Fedit%3Fimage%3D%2Fapi%2Ffiles%2Fa.png")).toBe("/login");
    expect(withoutInputs("/cinema?mode=shot")).toBe("/cinema?mode=shot");
    expect(withoutInputs("/")).toBe("/");
  });

  it("signing out leaves through that address, and Log in from search carries no input", async () => {
    const fs = await import("node:fs");
    const read = (p: string) => fs.readFileSync(`${process.cwd()}/${p}`, "utf8");
    const api = read("src/lib/api.ts");
    const start = api.indexOf("export async function signOut");
    const signOut = api.slice(start, api.indexOf("\n}", start));
    expect(signOut).toContain("window.location.replace(withoutInputs(window.location.href))");
    expect(signOut).not.toContain("reload()");
    expect(read("src/components/nav/search-palette.tsx")).toContain("signInHref(id, withoutInputs(`${location.pathname}${location.search}`))");
    // A guest's address is left as it is: nothing of theirs is written into it.
    expect(read("src/components/av/remember-input.ts")).toMatch(/if \(guest\) return;/);
  });
});
