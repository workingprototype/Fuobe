import { describe, expect, it } from "vitest";
import { readStoredChoice } from "@/components/studio/stored-list";
import { memoryKey } from "@/lib/studio-memory";
import { PERSON_LOCAL_PREFIXES } from "@/lib/viewer-storage";

const INTENSITIES = ["low", "medium", "high"] as const;

describe("readStoredChoice", () => {
  it("reads back a stored choice that is still offered", () => {
    expect(readStoredChoice("high", INTENSITIES, "medium")).toBe("high");
  });

  it("falls back with nothing stored, junk, or a choice no longer offered", () => {
    expect(readStoredChoice(null, INTENSITIES, "medium")).toBe("medium");
    expect(readStoredChoice(undefined, INTENSITIES, "medium")).toBe("medium");
    expect(readStoredChoice("", INTENSITIES, "medium")).toBe("medium");
    expect(readStoredChoice('{"x":1}', INTENSITIES, "medium")).toBe("medium");
    expect(readStoredChoice("HIGH", INTENSITIES, "medium")).toBe("medium");
    expect(readStoredChoice("1080p", ["480p", "720p"], "480p")).toBe("480p");
  });

  it("keeps the choices under the person's own keys, which go when they sign out", () => {
    for (const key of [memoryKey("evolution.intensity"), memoryKey("evolution.resolution.open"), memoryKey("fixFaces.style")])
      expect(PERSON_LOCAL_PREFIXES.some((p) => key.startsWith(p))).toBe(true);
  });
});
