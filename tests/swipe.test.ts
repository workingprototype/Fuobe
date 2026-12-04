import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SWIPE, swipeAxis, swipeFollow, swipeOutcome } from "@/lib/swipe";

const both = { zoomed: false, hasPrev: true, hasNext: true };

describe("a swipe across the viewer", () => {
  it("browses on a quick flick or a longer drag sideways", () => {
    expect(swipeOutcome({ dx: -60, dy: 5, ms: 200, ...both })).toBe("next");
    expect(swipeOutcome({ dx: 60, dy: -5, ms: 200, ...both })).toBe("prev");
    // Slow, but the picture followed the finger all the way.
    expect(swipeOutcome({ dx: -120, dy: 10, ms: 1500, ...both })).toBe("next");
    // Slow and short: it springs back.
    expect(swipeOutcome({ dx: -60, dy: 0, ms: 900, ...both })).toBeNull();
    expect(swipeOutcome({ dx: -30, dy: 0, ms: 100, ...both })).toBeNull();
  });

  it("does nothing past the first or last result", () => {
    expect(swipeOutcome({ dx: -150, dy: 0, ms: 200, zoomed: false, hasPrev: true, hasNext: false })).toBeNull();
    expect(swipeOutcome({ dx: 150, dy: 0, ms: 200, zoomed: false, hasPrev: false, hasNext: true })).toBeNull();
    expect(swipeOutcome({ dx: 150, dy: 0, ms: 200, zoomed: false, hasPrev: true, hasNext: false })).toBe("prev");
  });

  it("closes on a quick swipe down, never on a slow one, a swipe up or a slanting one", () => {
    expect(swipeOutcome({ dx: 10, dy: 150, ms: 300, ...both })).toBe("close");
    expect(swipeOutcome({ dx: 0, dy: SWIPE.close + 1, ms: 100, zoomed: false, hasPrev: false, hasNext: false })).toBe("close");
    expect(swipeOutcome({ dx: 0, dy: 150, ms: 900, ...both })).toBeNull();
    expect(swipeOutcome({ dx: 0, dy: -150, ms: 200, ...both })).toBeNull();
    expect(swipeOutcome({ dx: 90, dy: 100, ms: 200, ...both })).toBeNull();
    expect(swipeOutcome({ dx: 0, dy: 60, ms: 200, ...both })).toBeNull();
  });

  it("leaves a zoomed picture to pan", () => {
    expect(swipeOutcome({ dx: -200, dy: 0, ms: 100, ...both, zoomed: true })).toBeNull();
    expect(swipeOutcome({ dx: 0, dy: 200, ms: 100, ...both, zoomed: true })).toBeNull();
  });

  it("moves the picture with the finger, a third as far where there is nothing that way", () => {
    expect(swipeFollow(-90, true, true)).toBe(-90);
    expect(swipeFollow(-90, true, false)).toBe(-30);
    expect(swipeFollow(90, false, true)).toBe(30);
    expect(swipeFollow(90, true, false)).toBe(90);
  });

  it("tells sideways from down once the finger has moved a little", () => {
    expect(swipeAxis(3, 2)).toBeNull();
    expect(swipeAxis(-20, 4)).toBe("x");
    expect(swipeAxis(4, 20)).toBe("y");
  });
});

describe("the viewer", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/components/studio/viewer.tsx"), "utf8");

  it("swipes with pointer events from a touch or a pen, and keeps a mouse's drags for zoom and pan", () => {
    expect(src).toContain("swipeOutcome(");
    expect(src).toMatch(/pointerType === "mouse"\) return/);
    expect(src).not.toMatch(/onTouchStart|onTouchEnd/);
  });

  it("says where a result sits in its list, and the feed and the Library pass it", () => {
    expect(src).toContain("Result ${shownAt.at} of ${shownAt.of}");
    for (const f of ["src/components/studio/feed.tsx", "src/components/library-view.tsx"]) {
      expect(fs.readFileSync(path.join(__dirname, "..", f), "utf8"), f).toContain("position={{ at: pos + 1, of: flat.length }}");
    }
  });
});
