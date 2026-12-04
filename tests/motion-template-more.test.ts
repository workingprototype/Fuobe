import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@/lib/catalog/marketing";
import { initialState, MORE_EASY, templateLengths, templateMore } from "@/lib/motion/template";
import { MORE_EASY as EDITOR_MORE_EASY } from "@/lib/motion/kinetic-doc";

const byId = (id: string) => TEMPLATES.find((t) => t.id === id)!;

describe("a Marketing Kinetic template's More (Pace, Align, Length)", () => {
  it("holds the same choices as the Kinetic editor's More", () => {
    expect(MORE_EASY).toBe(EDITOR_MORE_EASY);
    expect(MORE_EASY).not.toContain("look");
  });

  it("holds Pace, Align and Length where the template has them, and counts nothing at the start", () => {
    const t = byId("ms-kinetic-headline");
    const m = templateMore(t, initialState(t));
    expect(m.names).toEqual(["Pace", "Align", "Length"]);
    expect(m.groups.map((g) => g.id)).toEqual(["pace", "align"]);
    expect(m).toMatchObject({ length: true, changed: 0 });
  });

  it("counts each choice and the length that differ from the opening state", () => {
    const t = byId("ms-kinetic-headline");
    const start = initialState(t);
    const align = start.controls.align === "left" ? "centre" : "left";
    const aligned = { ...start, controls: { ...start.controls, align } };
    expect(templateMore(t, aligned, start).changed).toBe(1);
    // Look stays in view and is not counted.
    expect(templateMore(t, { ...aligned, controls: { ...aligned.controls, look: "brand" } }, start).changed).toBe(1);
    const lengths = templateLengths(t);
    const longer = { ...aligned, duration: start.duration === lengths.max ? lengths.min : lengths.max };
    expect(templateMore(t, longer, start).changed).toBe(2);
  });

  it("holds only Length on the end card (Style and Mark stay in view)", () => {
    const t = byId("ms-end-card");
    const start = initialState(t);
    expect(templateMore(t, start)).toMatchObject({ groups: [], length: true, names: ["Length"], changed: 0 });
    expect(templateMore(t, { ...start, controls: { ...start.controls, style: "iris", mark: "name" } }).changed).toBe(0);
    expect(templateMore(t, { ...start, duration: 2 }).changed).toBe(start.duration === 2 ? 0 : 1);
  });

  it("holds Pace without Align where the template has no Align", () => {
    const t = byId("m2-line-reveal");
    expect(templateMore(t, initialState(t)).names).toEqual(["Pace", "Length"]);
  });
});
