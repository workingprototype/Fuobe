import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APPS, EFFECTS, MOTIONS } from "@/lib/catalog";
import { studioCount } from "@/lib/nav-model";

// The README's counts are the app's own: its studios (the bar's and Home's number), apps, camera motions and effects,
// and the workflow library's. Its buttons name no count (an image can't follow the catalog).
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const readme = read("README.md");
const numbers = (re: RegExp, text = readme) => re.exec(text)?.slice(1).map(Number);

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

  it("the showcase buttons name no count, in their pictures or their words", () => {
    const buttons = fs.readdirSync(path.join(process.cwd(), "docs/media/buttons")).filter((f) => f.startsWith("browse-"));
    expect(buttons.length).toBeGreaterThanOrEqual(8);
    for (const f of buttons) expect(read(`docs/media/buttons/${f}`), f).not.toMatch(/(?:aria-label="|<title>)Browse all \d/);
    expect(readme).not.toMatch(/alt="Browse all \d/);
  });

  it("the workflow library's count and how many are validated are the manifest's", () => {
    const { workflows } = JSON.parse(read("workflows/comfyui/manifest.json")) as { workflows: { validated: boolean }[] };
    expect(numbers(/(\d+) API-format workflows, (\d+) of them validated/)).toEqual([workflows.length, workflows.filter((w) => w.validated).length]);
  });

  it("Features names as many apps, camera motions and effects", () => {
    const features = read("docs/FEATURES.md");
    expect(numbers(/(\d+) camera motions, (\d+) effects and (\d+) apps/, features)).toEqual([MOTIONS.length, EFFECTS.length, APPS.length]);
    expect(numbers(/\), (\d+) apps, (\d+) camera motions \(mix any two\), (\d+) effects;/, features)).toEqual([APPS.length, MOTIONS.length, EFFECTS.length]);
  });
});
