import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "@/components/ui/button";

const globals = readFileSync(path.join(__dirname, "../src/app/globals.css"), "utf8");
const SMALL = ["xs", "sm", "icon-xs", "icon-sm"] as const;
/** A small Button, or any small control marked data-touch (a raw <button> such as a thumbnail's remove dot). */
const TARGET = ':is([data-slot="button"]:is([data-size="xs"], [data-size="sm"], [data-size="icon-xs"], [data-size="icon-sm"]), [data-touch])';
const ANCHOR = `@media (pointer: coarse) {\n    ${TARGET}`;
const coarse = () => {
  const at = globals.indexOf(ANCHOR);
  expect(at).toBeGreaterThan(0);
  return globals.slice(at);
};

/** The reach past one edge, as the ::after's inset works it out: half of what the side lacks of 44 px, at most `cap`. */
function reach(side: number, cap = 22): number {
  return Math.min(cap, Math.max(0, (44 - side) / 2));
}

describe("small buttons under a finger", () => {
  it("gives every small size a 44 px ::after on coarse pointers only", () => {
    const c = coarse();
    for (const size of SMALL) expect(c).toContain(`[data-size="${size}"]`);
    expect(c).toMatch(/::after \{\s*content: "";\s*position: absolute;/);
    expect(c).toContain("inset-inline: max(calc(-1 * var(--touch-x, 22px)), min(0px, calc(50% - 22px)))");
    expect(c).toContain("inset-block: max(calc(-1 * var(--touch-y, 22px)), min(0px, calc(50% - 22px)))");
    // Only under the media query: nothing changes with a mouse.
    expect(globals.slice(0, globals.indexOf(ANCHOR))).not.toContain('[data-size="icon-xs"]');
    expect(globals.slice(0, globals.indexOf(ANCHOR))).not.toContain("[data-touch]");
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
    const c = coarse();
    // Right after another control (drawn under it): nothing back over that control.
    expect(c).toContain(`[tabindex]) + ${TARGET}::after {\n      inset-inline-start: 0;`);
    // Right before a control drawn under it (not another small target): nothing forward over it.
    expect(c).toContain(`${TARGET}:has(+ :is(button, a, input, select, textarea, [role="button"], [tabindex]):not(${TARGET}))::after {\n      inset-inline-end: 0;`);
  });

  it("lets a small raw control opt in with data-touch, under the same rules", () => {
    const c = coarse();
    expect(c).toContain(`${TARGET} {\n      position: relative;`);
    expect(c).toContain(`${TARGET}::after {\n      content: "";`);
    // One set of rules: data-touch is never written as a second copy.
    expect(globals.match(/\[data-touch\]/g)?.length).toBe(5);
  });
});
