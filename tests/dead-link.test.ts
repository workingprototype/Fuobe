import { describe, expect, it } from "vitest";
import { cameFromHere, deadLinkQuery, looksLikeId } from "@/lib/dead-link";

describe("deadLinkQuery", () => {
  it("takes the last name in the path, as words", () => {
    expect(deadLinkQuery("/apps/relite-tool?x=1")).toBe("relite tool");
    expect(deadLinkQuery("/apps/nothing-here")).toBe("nothing here");
    expect(deadLinkQuery("/effects/neon_glow/#top")).toBe("neon glow");
    expect(deadLinkQuery("/apps/image2video")).toBe("image2video");
    expect(deadLinkQuery("/docs/guide.html")).toBe("guide");
    expect(deadLinkQuery("/apps/caf%C3%A9-look")).toBe("café look");
  });

  it("drops ids and steps back to the name before them", () => {
    expect(deadLinkQuery("/cinema/V1StGXR8_Z5jdHi6B-myT")).toBe("cinema");
    expect(deadLinkQuery("/library/12345")).toBe("library");
    expect(deadLinkQuery("/canvas/saved/0b9f5a0e-6c1d-4e7a-9d8b-2f4c1a7e3b20")).toBe("saved");
    expect(deadLinkQuery("/layers/a3f9c2e81b44d0")).toBe("layers");
  });

  it("is empty for the root and for junk, and stays short", () => {
    expect(deadLinkQuery("/")).toBe("");
    expect(deadLinkQuery("")).toBe("");
    expect(() => deadLinkQuery("/apps/%E0%A4%A")).not.toThrow();
    const long = deadLinkQuery("/apps/" + "word-".repeat(20));
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith(" ")).toBe(false);
    expect(long).toMatch(/word$/);
  });

  it("tells ids from names", () => {
    expect(looksLikeId("relite-tool")).toBe(false);
    expect(looksLikeId("h3")).toBe(false);
    expect(looksLikeId("image2video")).toBe(false);
    expect(looksLikeId("Xy7Kp2Qa")).toBe(true);
  });
});

describe("cameFromHere", () => {
  it("is true only for a page on this site", () => {
    expect(cameFromHere("https://example.com/apps", "https://example.com")).toBe(true);
    expect(cameFromHere("https://other.com/x", "https://example.com")).toBe(false);
    expect(cameFromHere("", "https://example.com")).toBe(false);
    expect(cameFromHere("not a url", "https://example.com")).toBe(false);
  });
});
