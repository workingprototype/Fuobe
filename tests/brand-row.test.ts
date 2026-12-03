import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { brandSummary } from "@/components/motion/brand-row";

const source = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("the Brand row's button", () => {
  it("says the brand's name and fonts as they are now", () => {
    expect(brandSummary({ name: "Northwind", colors: ["#111111", "#eeeeee"], fonts: { heading: "Fraunces", body: "Inter" } })).toBe("Northwind · Fraunces and Inter");
  });

  it("says Your brand before a name is typed", () => {
    expect(brandSummary({ name: "  ", colors: ["#111111"], fonts: { heading: "Inter", body: "" } })).toBe("Your brand · Inter");
  });

  it("is remembered open or closed for each editor on its own", () => {
    expect(source("src/components/motion/brand-row.tsx")).toMatch(/id = "kinetic\.brand"/);
    expect(source("src/components/marketing/kinetic-template.tsx").match(/<BrandRow id="marketing\.brand"/g)).toHaveLength(2);
  });
});

describe("an owner's Settings section", () => {
  it("opens by itself while it needs setting up and never closes by itself", () => {
    const s = source("src/components/settings-section.tsx");
    expect(s).toMatch(/if \(wantsOpen && !wasOpen\) setWasOpen\(true\);/);
    expect(s).toMatch(/defaultOpen=\{wantsOpen \|\| wasOpen\}/);
  });
});
