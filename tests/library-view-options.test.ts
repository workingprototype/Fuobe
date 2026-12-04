import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULTS, viewChanged, type ViewPrefs } from "@/components/library/view-options";

const view = (over: Partial<ViewPrefs> = {}): ViewPrefs => ({ ...DEFAULTS, ...over });

describe("the Library's View button", () => {
  it("says nothing changed for the usual view", () => {
    expect(viewChanged(view())).toEqual([]);
  });

  it("counts each choice that differs from the usual view", () => {
    expect(viewChanged(view({ layout: "square" }))).toEqual(["layout"]);
    expect(viewChanged(view({ layout: "square", size: 300, order: "oldest" }))).toEqual(["layout", "size", "order"]);
    expect(viewChanged(view({ fit: true, splitByDate: false, stacks: false }))).toEqual(["fit", "splitByDate", "stacks"]);
  });

  it("leaves out the choices not in effect: previews and card size in a list, order and stacks on a tab that keeps its own", () => {
    expect(viewChanged(view({ layout: "list", fit: true, size: 300 }))).toEqual(["layout"]);
    expect(viewChanged(view({ order: "oldest", stacks: false }), { order: false, stacks: false })).toEqual([]);
    expect(viewChanged(view({ order: "oldest", stacks: false }), { order: true, stacks: true })).toEqual(["stacks", "order"]);
  });

  it("moves through each choice by arrow keys, one Tab stop per group, and offers the usual view back", () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "../src/components/library", f), "utf8");
    const options = read("view-options.tsx");
    expect(options).toContain("onKeyDown={radioKeys}");
    expect(options).toContain("Usual view");
    expect(options).toMatch(/changed \? `View options, \$\{changed\} changed`/);
    expect(read("filters.tsx").match(/onKeyDown=\{radioKeys\}/g)).toHaveLength(4);
    expect(read("folders.tsx")).toContain('aria-label="Colour" onKeyDown={radioKeys}');
  });
});
