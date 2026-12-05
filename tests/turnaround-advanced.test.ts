import { describe, expect, it } from "vitest";
import { DEFAULT_PATH, TURN_PATHS, turnAdvancedChanged } from "@/lib/catalog/turnaround";

describe("turnAdvancedChanged", () => {
  it("is 0 at the dialog's start", () => {
    expect(turnAdvancedChanged({})).toBe(0);
    expect(turnAdvancedChanged({ fill: undefined, fillWith: "angles", path: undefined })).toBe(0);
    expect(turnAdvancedChanged({ fill: true, fillWith: "angles", path: DEFAULT_PATH })).toBe(0);
  });

  it("counts the missing sides switched off, QMA picked and another camera path", () => {
    expect(turnAdvancedChanged({ fill: false })).toBe(1);
    expect(turnAdvancedChanged({ fillWith: "qma" })).toBe(1);
    const other = TURN_PATHS.find((p) => p.id !== DEFAULT_PATH)!.id;
    expect(turnAdvancedChanged({ path: other })).toBe(1);
    expect(turnAdvancedChanged({ fill: false, fillWith: "qma", path: other })).toBe(3);
  });

  it("leaves out what the dialog doesn't show (undefined)", () => {
    expect(turnAdvancedChanged({ fill: undefined, fillWith: undefined, path: undefined })).toBe(0);
  });
});
