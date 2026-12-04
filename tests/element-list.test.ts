import { describe, expect, it } from "vitest";
import { elementBlocker, elementsView, tabFromParam } from "@/lib/element-list";
import { ELEMENT_KINDS, type ElementKind } from "@/lib/catalog/elements";

// The New element dialog says what Save is waiting for; the Elements page counts each kind, searches and reads ?kind=.

describe("elementBlocker", () => {
  const base = { name: "Maya", refs: 1, description: "", uploading: false };
  it("asks for a name first", () => {
    expect(elementBlocker({ ...base, name: "  " })).toBe("Add a name");
  });
  it("waits for uploads", () => {
    expect(elementBlocker({ ...base, uploading: true })).toBe("Waiting for uploads");
  });
  it("asks for a photo or a description", () => {
    expect(elementBlocker({ ...base, refs: 0 })).toBe("Add a photo or a short description");
    expect(elementBlocker({ ...base, refs: 0, description: " warm smile " })).toBeNull();
  });
  it("is null when it can be saved", () => {
    expect(elementBlocker(base)).toBeNull();
  });
});

const el = (kind: ElementKind, name: string, description: string | null = null) => ({ kind, name, handle: name.replace(/\s+/g, "_"), description });
const list = [el("character", "Maya", "copper hair"), el("character", "Sam"), el("location", "Rooftop bar", "neon at night"), el("prop", "Red sneaker")];

describe("elementsView", () => {
  it("counts every kind and shows the picked one", () => {
    const v = elementsView(list, { kind: "character" });
    expect(v.shown.map((e) => e.name)).toEqual(["Maya", "Sam"]);
    expect(v.counts).toMatchObject({ all: 4, character: 2, location: 1, prop: 1 });
    expect(v.counts.voice ?? 0).toBe(0);
  });
  it("searches names, handles and descriptions, and counts what the search finds", () => {
    expect(elementsView(list, { kind: "all", q: "NEON" }).shown.map((e) => e.name)).toEqual(["Rooftop bar"]);
    expect(elementsView(list, { kind: "all", q: "@rooftop_" }).shown.map((e) => e.name)).toEqual(["Rooftop bar"]);
    const v = elementsView(list, { kind: "location", q: "a" });
    expect(v.counts).toMatchObject({ all: 4, character: 2, location: 1 });
    expect(elementsView(list, { kind: "all", q: "nothing like it" }).shown).toEqual([]);
  });
  it("shows everything for a blank search", () => {
    expect(elementsView(list, { kind: "all", q: "   " }).shown).toHaveLength(4);
  });
});

describe("tabFromParam", () => {
  const kinds = ELEMENT_KINDS.map((k) => k.kind);
  it("reads a kind from the address and falls back to all", () => {
    expect(tabFromParam("location", kinds)).toBe("location");
    expect(tabFromParam("nope", kinds)).toBe("all");
    expect(tabFromParam(null, kinds)).toBe("all");
  });
});
