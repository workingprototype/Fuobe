import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runInNewContext } from "node:vm";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FAVOURITE_PRESETS, FAVOURITES_TAB, RECENT_PRESETS } from "@/lib/preset-lists";
import type { PresetCardData } from "@/lib/preset-cards";

// A gallery is prerendered: its Recently used row and Favourites tab come from this browser's storage. Their room is
// there from the first paint (a script marks the box before it paints), so the grid never moves down after hydration.

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/motions",
  useSearchParams: () => new URLSearchParams(),
}));

const { galleryListsScript, PresetGallery } = await import("@/components/preset-gallery");
const { readStoredList } = await import("@/components/studio/stored-list");

/** Runs the gallery's first-paint script against this storage; returns the attributes it set on the gallery's box. */
function runScript(ids: string[], stored: Record<string, string>) {
  const attrs: Record<string, string> = {};
  const root = { setAttribute: (k: string, v: string) => (attrs[k] = v) };
  runInNewContext(galleryListsScript(ids), {
    document: { currentScript: { parentElement: root } },
    localStorage: { getItem: (k: string) => stored[k] ?? null },
    JSON,
    Array,
  });
  return attrs;
}

describe("the gallery's first paint", () => {
  it("marks recents and favourites only when some are in this gallery", () => {
    expect(runScript(["orbit", "dolly"], {})).toEqual({});
    expect(runScript(["orbit", "dolly"], { [RECENT_PRESETS]: JSON.stringify(["glitch"]) })).toEqual({});
    expect(runScript(["orbit", "dolly"], { [RECENT_PRESETS]: JSON.stringify(["glitch", "dolly"]) })).toEqual({ "data-recents": "" });
    expect(runScript(["orbit"], { [FAVOURITE_PRESETS]: JSON.stringify(["orbit"]) })).toEqual({ "data-favs": "" });
    // Anything unreadable is nothing.
    expect(runScript(["orbit"], { [RECENT_PRESETS]: "{oops", [FAVOURITE_PRESETS]: "3" })).toEqual({});
  });

  it("keeps a closing tag out of the script", () => {
    expect(galleryListsScript(["</script><b>"])).not.toContain("</script>");
  });

  it("renders the row's room and the Favourites tab, unseen until marked, with the script before them", () => {
    const p = (id: string): PresetCardData => ({ id, name: id, description: "", category: "Orbit", hue: 0, preview: { kind: "none" } }) as unknown as PresetCardData;
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(PresetGallery, { presets: [p("orbit"), p("dolly")], categories: ["Orbit"], href: "/video?preset={id}" })),
    );
    const script = html.indexOf("<script");
    expect(script).toBeGreaterThan(-1);
    expect(html.indexOf("[[data-recents]_&amp;]:block")).toBeGreaterThan(script);
    const fav = html.match(new RegExp(`<button[^>]*data-cat="${FAVOURITES_TAB}"[^>]*>`))?.[0] ?? "";
    expect(fav).toContain("hidden [[data-favs]_&amp;]:inline-flex");
    // Favourites keeps its place in front of All.
    expect(html.indexOf(`data-cat="${FAVOURITES_TAB}"`)).toBeLessThan(html.indexOf('data-cat="All"'));
  });
});

describe("a stored list", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is the same empty list as the server's when nothing is stored", () => {
    const store: Record<string, string> = {};
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null });
    const a = readStoredList("fuobe.test.empty");
    store["fuobe.test.blank"] = "[]";
    const b = readStoredList("fuobe.test.blank");
    expect(a).toHaveLength(0);
    expect(a).toBe(b);
    store["fuobe.test.blank"] = JSON.stringify(["x"]);
    expect(readStoredList("fuobe.test.blank")).toEqual(["x"]);
  });
});
