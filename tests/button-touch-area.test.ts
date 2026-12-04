import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "@/components/ui/button";

const globals = readFileSync(path.join(__dirname, "../src/app/globals.css"), "utf8");
const SMALL = ["xs", "sm", "icon-xs", "icon-sm"] as const;

/** The reach past one edge, as the ::after's inset works it out: half of what the side lacks of 44 px, at most `cap`. */
function reach(side: number, cap = 22): number {
  return Math.min(cap, Math.max(0, (44 - side) / 2));
}

describe("small buttons under a finger", () => {
  it("gives every small size a 44 px ::after on coarse pointers only", () => {
    const coarse = globals.slice(globals.indexOf("@media (pointer: coarse) {\n    [data-slot=\"button\"]"));
    for (const size of SMALL) expect(coarse).toContain(`[data-size="${size}"]`);
    expect(coarse).toMatch(/::after \{\s*content: "";\s*position: absolute;/);
    expect(coarse).toContain("inset-inline: max(calc(-1 * var(--touch-x, 22px)), min(0px, calc(50% - 22px)))");
    expect(coarse).toContain("inset-block: max(calc(-1 * var(--touch-y, 22px)), min(0px, calc(50% - 22px)))");
    // Only under the media query: nothing changes with a mouse.
    expect(globals.slice(0, globals.indexOf("@media (pointer: coarse) {\n    [data-slot=\"button\"]"))).not.toContain('[data-size="icon-xs"]');
  });

  it("reaches 44 px from each small size's own height, and not past a row's cap", () => {
    const height: Record<(typeof SMALL)[number], number> = { xs: 24, sm: 28, "icon-xs": 24, "icon-sm": 28 };
    for (const size of SMALL) {
      const cls = buttonVariants({ size });
      expect(cls).toMatch(size.startsWith("icon") ? /\bsize-(6|7)\b/ : /\bh-(6|7)\b/);
      expect(height[size] + 2 * reach(height[size])).toBe(44);
    }
    // A row with 4 px between its buttons caps the reach at 2 px each side, so the targets meet halfway.
    expect(reach(24, 2)).toBe(2);
    // A 44 px button reaches nowhere.
    expect(reach(44)).toBe(0);
  });

  it("never reaches over the face of the control beside it", () => {
    const coarse = globals.slice(globals.indexOf("@media (pointer: coarse) {\n    [data-slot=\"button\"]"));
    // Right after another control (drawn under it): nothing back over that control.
    expect(coarse).toMatch(/\[tabindex\]\) \+ \[data-slot="button"\]:is\([^)]*\)::after \{\s*inset-inline-start: 0;/);
    // Right before a control drawn under it (not another small button): nothing forward over it.
    expect(coarse).toMatch(/:has\(\+ :is\([^)]*\):not\(\[data-slot="button"\]:is\([^)]*\)\)\)::after \{\s*inset-inline-end: 0;/);
  });
});
