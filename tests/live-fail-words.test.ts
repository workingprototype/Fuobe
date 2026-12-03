import { describe, expect, it } from "vitest";
import { liveFailWords } from "@/components/live/live-transport";

// Live edit's errors with no words of their own read plainly, with no status codes.

describe("liveFailWords", () => {
  it("never shows a status code, and says when a picture is too big", () => {
    for (const what of ["start", "add", "render", "comfy-add", "comfy-render"] as const) {
      for (const status of [400, 413, 500, 502]) expect(liveFailWords(what, status)).not.toMatch(/\d{3}/);
    }
    expect(liveFailWords("add", 413)).toMatch(/too big/);
    expect(liveFailWords("comfy-add", 413)).toMatch(/too big/);
    expect(liveFailWords("add", 500)).not.toMatch(/too big/);
    expect(liveFailWords("render", 413)).not.toMatch(/too big/);
  });
});
