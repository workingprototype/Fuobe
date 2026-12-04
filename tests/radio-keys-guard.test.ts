import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * A row of role="radio" options is one Tab stop that the arrow keys move through (src/components/studio/radio-keys.ts:
 * onKeyDown={radioKeys} on the group, tabIndex={radioTab(selected)} on each option). Every role="radiogroup" element in
 * src/components carries an onKeyDown. The files below still have groups without one, with how many; the list only
 * shrinks: fix a group and lower (or drop) its count.
 */

const ROOT = path.resolve(__dirname, "..");

const KNOWN: Record<string, number> = {
  "src/components/ads/ad-editor.tsx": 1,
  "src/components/ads/creative-grid.tsx": 1,
  "src/components/ads/multiplier.tsx": 1,
  "src/components/any-angle/any-angle-tool.tsx": 1,
  "src/components/audio-tools/before-after-audio.tsx": 1,
  "src/components/audio-tools/design-voice-tool.tsx": 1,
  "src/components/body-double/body-double-tool.tsx": 1,
  "src/components/body-double/live-view.tsx": 1,
  "src/components/canvas/board.tsx": 1,
  "src/components/canvas/nodes.tsx": 2,
  "src/components/captions/captions-studio.tsx": 4,
  "src/components/chat/make.tsx": 1,
  "src/components/cinema/blockout-builder.tsx": 2,
  "src/components/cinema/blockout-panel.tsx": 1,
  "src/components/cinema/cinema-feed.tsx": 1,
  "src/components/cinema/director-panel.tsx": 4,
  "src/components/cinema/folder-sidebar.tsx": 1,
  "src/components/cinema/palette-editor.tsx": 1,
  "src/components/cinema/prompt-bar.tsx": 2,
  "src/components/cinema/scene-path.tsx": 2,
  "src/components/cinema/scene-props.tsx": 2,
  "src/components/cinema/scene-viewer.tsx": 2,
  "src/components/cinema/soul-builders.tsx": 2,
  "src/components/dub/dub-studio.tsx": 1,
  "src/components/fashion/fashion-view.tsx": 1,
  "src/components/genjutsu/openjutsu-panels.tsx": 1,
  "src/components/gpu/connect-choice.tsx": 1,
  "src/components/home/body-double-showcase.tsx": 1,
  "src/components/home-view.tsx": 1,
  "src/components/katana/katana-studio.tsx": 1,
  "src/components/kinetic/controls.tsx": 2,
  "src/components/kinetic/preset-row.tsx": 1,
  "src/components/library/filters.tsx": 4,
  "src/components/library/folders.tsx": 1,
  "src/components/library/view-options.tsx": 1,
  "src/components/marketing/click-to-ad.tsx": 3,
  "src/components/marketing/marketing-studio.tsx": 3,
  "src/components/marketing/template-gallery.tsx": 1,
  "src/components/model3d/model-card.tsx": 1,
  "src/components/model3d/model3d-studio.tsx": 2,
  "src/components/model3d/splat-viewer.tsx": 1,
  "src/components/motion/easy-chips.tsx": 2,
  "src/components/settings-form.tsx": 1,
  "src/components/storyboard-view.tsx": 5,
  "src/components/studio/frames-strip.tsx": 2,
  "src/components/studio/result-actions.tsx": 1,
  "src/components/studio/run-on.tsx": 1,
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

/** The JSX opening tag around `at`: back to its `<Name`, on to the `>` outside any {…} or string. */
function openingTag(src: string, at: number): string {
  let s = at;
  while (s > 0 && !(src[s] === "<" && /[A-Za-z]/.test(src[s + 1] ?? ""))) s--;
  let depth = 0;
  let quote: string | null = null;
  for (let i = s + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote && src[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || (c === "`" && depth > 0)) quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return src.slice(s, i + 1);
  }
  return src.slice(s);
}

/** How many role="radiogroup" elements in a source have no onKeyDown. */
function groupsWithoutKeys(src: string): number {
  let n = 0;
  for (const m of src.matchAll(/role=(?:"radiogroup"|\{"radiogroup"\})/g)) if (!/\bonKeyDown\b/.test(openingTag(src, m.index))) n++;
  return n;
}

describe("radio groups move with the arrow keys", () => {
  it("reads a group's own tag only", () => {
    expect(groupsWithoutKeys(`<div role="radiogroup" onKeyDown={radioKeys}>`)).toBe(0);
    expect(groupsWithoutKeys(`<div className={cn("a", b > 1 && "c")} role="radiogroup">\n<button onKeyDown={x} />`)).toBe(1);
    expect(groupsWithoutKeys(`<TabRow\n  role="radiogroup"\n  aria-label="Who"\n  onKeyDown={radioKeys}\n>`)).toBe(0);
  });

  it("has keys on every group outside the known list", () => {
    const found: Record<string, number> = {};
    for (const f of sources("src/components")) {
      const n = groupsWithoutKeys(fs.readFileSync(path.join(ROOT, f), "utf8"));
      if (n) found[f] = n;
    }
    const added = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0));
    expect(added, "put onKeyDown={radioKeys} on these groups and tabIndex={radioTab(selected)} on their options").toEqual([]);
    const fixed = Object.entries(KNOWN).filter(([f, n]) => (found[f] ?? 0) < n);
    expect(fixed, "fixed: lower or drop these entries in KNOWN").toEqual([]);
  });
});
