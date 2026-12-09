import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APPS, EFFECTS, MOTIONS } from "@/lib/catalog";
import { studioCount } from "@/lib/nav-model";

// The README's counts are the app's own: its studios (the bar's and Home's number), apps, camera motions and effects.
const readme = fs.readFileSync(path.join(process.cwd(), "README.md"), "utf8");
const numbers = (re: RegExp) => re.exec(readme)?.slice(1).map(Number);

describe("the README's counts", () => {
  it("the Features headline and its line name the app's studios, apps, effects and moves", () => {
    expect(numbers(/<h3>(\d+) studios, (\d+) apps, (\d+) effects and moves<\/h3>/)).toEqual([studioCount(), APPS.length, MOTIONS.length + EFFECTS.length]);
    expect(numbers(/(\d+) camera motions \(mix any two\), (\d+) effects and (\d+) apps/)).toEqual([MOTIONS.length, EFFECTS.length, APPS.length]);
  });

  it("the showcase names as many camera motions, effects and apps", () => {
    expect(numbers(/<b>(\d+) camera motions\.<\/b>/)).toEqual([MOTIONS.length]);
    expect(numbers(/<b>(\d+) effects\.<\/b>/)).toEqual([EFFECTS.length]);
    expect(numbers(/<b>(\d+) apps\.<\/b>/)).toEqual([APPS.length]);
  });
});
