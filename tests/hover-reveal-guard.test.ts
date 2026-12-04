import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Buttons that show on hover must show on a touch screen too, which has nothing to hover with. A width breakpoint
 * (sm:opacity-0 with group-hover) hides them from a tablet held by hand; src/lib/ui-classes.ts has the pointer-fine
 * pattern (REVEAL_GROUP on the card, HOVER_REVEAL on each button). The files below still use the old pattern, with how
 * many lines; the list only shrinks: fix a line and lower (or drop) its count.
 */

const ROOT = path.resolve(__dirname, "..");

const KNOWN: Record<string, number> = {
  "src/components/ads/ads-home.tsx": 1,
  "src/components/ads/creative-grid.tsx": 1,
  "src/components/ads/multiplier.tsx": 1,
  "src/components/av/cue-editor.tsx": 1,
  "src/components/brand/fields.tsx": 1,
  "src/components/brand/image-list.tsx": 2,
  "src/components/brand/products.tsx": 1,
  "src/components/canvas/visitor-boards.tsx": 1,
  "src/components/cinema/director-panel.tsx": 1,
  "src/components/cinema/elements-panel.tsx": 1,
  "src/components/cinema/palette-editor.tsx": 1,
  "src/components/faceless/cards.tsx": 1,
  "src/components/marketing/runs.tsx": 1,
  "src/components/palettes/palette-editor.tsx": 1,
  "src/components/photodump/photodump-view.tsx": 1,
  "src/components/photodump/results.tsx": 1,
  "src/components/shorts/preset-card.tsx": 1,
  "src/components/storyboard-view.tsx": 2,
  "src/components/studio/feed.tsx": 1,
  "src/components/studio/model-picker.tsx": 1,
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...sources(rel));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}

/** A width breakpoint that hides (not a pointer-fine one), on a line that shows it again on group hover. */
const WIDTH_HIDE = /(?<![\w:-])(?:sm|md|lg|xl|2xl):opacity-0\b/;

function hoverOnlyLines(src: string): number {
  return src.split("\n").filter((line) => WIDTH_HIDE.test(line) && line.includes("group-hover")).length;
}

describe("hover-only buttons show on touch screens", () => {
  it("reads the old pattern, and not the pointer-fine one", () => {
    expect(hoverOnlyLines(`className="opacity-100 sm:opacity-0 sm:group-hover/x:opacity-100"`)).toBe(1);
    expect(hoverOnlyLines(`className="md:opacity-0 group-hover:opacity-100"`)).toBe(1);
    expect(hoverOnlyLines(`className="pointer-fine:sm:opacity-0 pointer-fine:group-hover:opacity-100"`)).toBe(0);
    expect(hoverOnlyLines(`className="sm:opacity-0 transition-opacity"`)).toBe(0);
  });

  it("uses HOVER_REVEAL outside the known list", () => {
    const found: Record<string, number> = {};
    for (const f of sources("src/components")) {
      const n = hoverOnlyLines(fs.readFileSync(path.join(ROOT, f), "utf8"));
      if (n) found[f] = n;
    }
    const added = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0));
    expect(added, "use REVEAL_GROUP and HOVER_REVEAL from src/lib/ui-classes.ts on these").toEqual([]);
    const fixed = Object.entries(KNOWN).filter(([f, n]) => (found[f] ?? 0) < n);
    expect(fixed, "fixed: lower or drop these entries in KNOWN").toEqual([]);
  });
});
