import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// A slot's larger view and a motion or effect picker, for keyboards and screen readers.

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/video",
  useSearchParams: () => new URLSearchParams(),
}));

const { pickerFocus } = await import("@/components/studio/preset-chips");

describe("a motion or effect picker as it opens", () => {
  const search = { tagName: "INPUT" } as unknown as HTMLInputElement;
  const box = { querySelector: () => search } as unknown as HTMLElement;

  it("puts the focus in its search with a keyboard and mouse", () => {
    expect(pickerFocus(box, false)).toBe(search);
  });

  it("puts the focus on the picker itself on touch, so a screen reader goes into it", () => {
    expect(pickerFocus(box, true)).toBe(box);
    expect(pickerFocus(null, true)).toBeNull();
  });
});

describe("a slot's larger view", () => {
  it("sits beside the tile's tooltip, not inside its trigger", () => {
    const src = readFileSync(path.join(__dirname, "../src/components/studio/media-slot.tsx"), "utf8");
    const fn = src.slice(src.indexOf("export function MediaSlot"));
    const tooltipEnd = fn.indexOf("</Tooltip>");
    expect(tooltipEnd).toBeGreaterThan(-1);
    expect(fn.indexOf("<SlotLightbox")).toBeGreaterThan(tooltipEnd);
  });
});
