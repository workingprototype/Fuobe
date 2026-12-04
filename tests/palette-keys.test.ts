import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { paletteKey } from "@/lib/palette-keys";

const key = (k: string, over: { ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean } = {}) => ({ key: k, ctrlKey: false, metaKey: false, ...over });

describe("the search palette's keys", () => {
  it("Esc clears what was typed first, and closes the palette once the field is empty", () => {
    expect(paletteKey(key("Escape"), { q: "upscale", scope: false })).toBe("clear");
    expect(paletteKey(key("Escape"), { q: "", scope: false })).toBeNull();
    expect(paletteKey(key("Escape"), { q: "", scope: true })).toBeNull();
  });

  it("Backspace in an empty field leaves the area; with words typed it deletes as usual", () => {
    expect(paletteKey(key("Backspace"), { q: "", scope: true })).toBe("unscope");
    expect(paletteKey(key("Backspace"), { q: "a", scope: true })).toBeNull();
    expect(paletteKey(key("Backspace"), { q: "", scope: false })).toBeNull();
    expect(paletteKey(key("Backspace", { ctrlKey: true }), { q: "", scope: true })).toBeNull();
  });

  it("Ctrl+Enter (⌘Enter on a Mac) opens in a new tab; Enter alone opens here", () => {
    expect(paletteKey(key("Enter", { ctrlKey: true }), { q: "", scope: false })).toBe("new-tab");
    expect(paletteKey(key("Enter", { metaKey: true }), { q: "studio", scope: true })).toBe("new-tab");
    expect(paletteKey(key("Enter"), { q: "studio", scope: false })).toBeNull();
  });

  it("leaves every key to an input method putting a word together", () => {
    for (const k of ["Escape", "Backspace", "Enter"]) expect(paletteKey(key(k, { isComposing: true, ctrlKey: k === "Enter" }), { q: "", scope: true }), k).toBeNull();
    expect(paletteKey(key("Escape", { isComposing: true }), { q: "日本", scope: false })).toBeNull();
  });

  it("is wired into the palette: Esc through the dialog, Backspace on the field, Ctrl+Enter before the list's own Enter", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/components/nav/search-palette.tsx"), "utf8");
    expect(src).toContain("onEscapeKeyDown=");
    expect(src).toContain("onKeyDownCapture=");
    expect(src).toContain('window.open(href, "_blank", "noopener")');
    expect(src).toContain('"Searching everything"');
  });
});
