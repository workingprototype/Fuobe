import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { feedMove } from "@/lib/card-nav";

describe("arrow keys in a studio feed", () => {
  // Runs newest first: four results, one, a run still going (none), two.
  const counts = [4, 1, 0, 2];

  it("step through a run's results and on into the run before or after", () => {
    expect(feedMove("ArrowRight", { group: 0, tile: 0 }, counts)).toEqual({ group: 0, tile: 1 });
    expect(feedMove("ArrowRight", { group: 0, tile: 3 }, counts)).toEqual({ group: 1, tile: 0 });
    expect(feedMove("ArrowLeft", { group: 1, tile: 0 }, counts)).toEqual({ group: 0, tile: 3 });
    expect(feedMove("ArrowLeft", { group: 0, tile: 2 }, counts)).toEqual({ group: 0, tile: 1 });
  });

  it("go up and down a run at the same place, or its last result when it has fewer", () => {
    expect(feedMove("ArrowDown", { group: 0, tile: 2 }, counts)).toEqual({ group: 1, tile: 0 });
    expect(feedMove("ArrowUp", { group: 1, tile: 0 }, counts)).toEqual({ group: 0, tile: 0 });
    expect(feedMove("ArrowUp", { group: 3, tile: 1 }, counts)).toEqual({ group: 1, tile: 0 });
  });

  it("skip a run with nothing to open (still going, or failed)", () => {
    expect(feedMove("ArrowDown", { group: 1, tile: 0 }, counts)).toEqual({ group: 3, tile: 0 });
    expect(feedMove("ArrowRight", { group: 1, tile: 0 }, counts)).toEqual({ group: 3, tile: 0 });
    expect(feedMove("ArrowLeft", { group: 3, tile: 0 }, counts)).toEqual({ group: 1, tile: 0 });
  });

  it("stop at the first and the last result, and leave other keys alone", () => {
    expect(feedMove("ArrowLeft", { group: 0, tile: 0 }, counts)).toBeNull();
    expect(feedMove("ArrowUp", { group: 0, tile: 1 }, counts)).toBeNull();
    expect(feedMove("ArrowRight", { group: 3, tile: 1 }, counts)).toBeNull();
    expect(feedMove("ArrowDown", { group: 3, tile: 0 }, counts)).toBeNull();
    expect(feedMove("Enter", { group: 0, tile: 0 }, counts)).toBeNull();
    expect(feedMove("ArrowRight", { group: 0, tile: 0 }, [1])).toBeNull();
    expect(feedMove("ArrowRight", { group: 2, tile: 0 }, counts)).toBeNull();
  });

  it("are wired to each result's Open button, and listed under ? while the feed shows results", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/components/studio/feed.tsx"), "utf8");
    expect(src).toContain("data-feed-open");
    expect(src).toContain("feedMove(key,");
    expect(src).toContain('closest("[data-hotkeys-off]")');
    expect(src).toContain("RESULTS_SHORTCUTS : undefined");
  });
});
