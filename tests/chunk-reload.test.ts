import { describe, expect, it } from "vitest";
import { CHUNK_RELOAD_GAP_MS, chunkReloadDue, isChunkLoadError } from "@/lib/chunk-reload";
import { loadsFully } from "@/components/update-available";

describe("a code file a newer build replaced", () => {
  it("is told apart from other errors", () => {
    const turbopack = Object.assign(new Error("Failed to load chunk /_next/static/chunks/abc.js from module 123"), { name: "ChunkLoadError" });
    expect(isChunkLoadError(turbopack)).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk app-layout failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/_next/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("boom", { cause: turbopack }))).toBe(true);
    expect(isChunkLoadError({ name: "ChunkLoadError" })).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("Loading chunk 7 failed")).toBe(true);
  });

  it("reloads the page once a minute at most, so a file that is really gone can't loop", () => {
    expect(chunkReloadDue(null, 1000)).toBe(true);
    expect(chunkReloadDue("garbage", 1000)).toBe(true);
    expect(chunkReloadDue("1000", 1000 + CHUNK_RELOAD_GAP_MS - 1)).toBe(false);
    expect(chunkReloadDue("1000", 1000 + CHUNK_RELOAD_GAP_MS)).toBe(true);
    // A clock that went back doesn't block it forever.
    expect(chunkReloadDue("5000", 1000)).toBe(true);
  });
});

describe("after a newer build is known", () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const here = "https://fuobe.test/video?x=1";
  const link = (href: string, extra: { target?: string; download?: string } = {}) => ({ href, target: "", ...extra });

  it("loads the next page of the site fully", () => {
    expect(loadsFully(click, link("https://fuobe.test/library"), here)).toBe(true);
    expect(loadsFully(click, link("https://fuobe.test/video?x=2"), here)).toBe(true);
  });

  it("leaves new tabs, downloads, other sites, the same page and handled clicks alone", () => {
    expect(loadsFully({ ...click, metaKey: true }, link("https://fuobe.test/library"), here)).toBe(false);
    expect(loadsFully({ ...click, ctrlKey: true }, link("https://fuobe.test/library"), here)).toBe(false);
    expect(loadsFully({ ...click, button: 1 }, link("https://fuobe.test/library"), here)).toBe(false);
    expect(loadsFully({ ...click, defaultPrevented: true }, link("https://fuobe.test/library"), here)).toBe(false);
    expect(loadsFully(click, link("https://fuobe.test/library", { target: "_blank" }), here)).toBe(false);
    expect(loadsFully(click, link("https://fuobe.test/api/files/a.mp4", { download: "a.mp4" }), here)).toBe(false);
    expect(loadsFully(click, link("https://example.com/"), here)).toBe(false);
    expect(loadsFully(click, link("https://fuobe.test/video?x=1#top"), here)).toBe(false);
    expect(loadsFully(click, link("mailto:hi@fuobe.test"), here)).toBe(false);
  });
});
