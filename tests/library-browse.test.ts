import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPlainClick } from "@/lib/use-tapped-tab";
import { nextCard, type CardBox } from "@/lib/card-nav";
import { createLongPress, LONG_PRESS_MS } from "@/lib/long-press";
import { createDeleteLater, DELETE_WAIT_MS } from "@/lib/delete-later";
import { compareSides, retryable, retryInTurn } from "@/lib/library-bulk";
import { studioCounts, STUDIO_FILTERS } from "@/lib/library-studios";
import { failedRunHref, reuseHrefFor, TOOL_APP_IDS } from "@/lib/run-trouble";
import { viewerOwnsAddress } from "@/lib/library";
import { filterFields, filtersFromParams, filtersToParams, hasFilters, NO_FILTERS, type Filters } from "@/components/library/filters";
import { APPS } from "@/lib/catalog";
import * as studios from "@/lib/studios";

afterEach(() => vi.useRealTimers());

describe("the Library's address keeps the search's filters", () => {
  const round = (f: Filters) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(filtersToParams(f))) if (v) sp.set(k, v);
    return filtersFromParams(sp);
  };

  it("reads back every filter it writes", () => {
    const all: Filters = { models: ["flux-2", "krea"], date: { id: "custom", from: "2026-11-01", to: "2026-11-30" }, status: "failed", review: "approved", pinned: true, steps: true, subfolders: true, studio: "video" };
    expect(round(all)).toEqual(all);
    expect(round({ ...NO_FILTERS, date: { id: "7d" } })).toEqual({ ...NO_FILTERS, date: { id: "7d" } });
    expect(round(NO_FILTERS)).toEqual(NO_FILTERS);
    // No filters: nothing in the address.
    expect(Object.values(filtersToParams(NO_FILTERS)).filter(Boolean)).toEqual([]);
  });

  it("ignores what it doesn't know", () => {
    const f = filtersFromParams(new URLSearchParams({ status: "exploded", review: "maybe", date: "custom", from: "nope", studio: "kitchen", pinned: "yes" }));
    expect(f).toEqual(NO_FILTERS);
    expect(filtersFromParams(new URLSearchParams({ review: "none" })).review).toBe("none");
  });

  it("a studio filters by its features and counts as a filter", () => {
    expect(filterFields({ ...NO_FILTERS, studio: "video" }).features).toEqual(["video", "motion:*", "effect:*"]);
    expect(filterFields(NO_FILTERS).features).toBeUndefined();
    expect(hasFilters({ ...NO_FILTERS, studio: "image" })).toBe(true);
  });
});

describe("Studio filter", () => {
  it("adds up each studio's runs from the counts per feature, and leaves out studios with none", () => {
    const counts = studioCounts([
      { id: "image", count: 3 },
      { id: "character:abc", count: 2 },
      { id: "motion:dolly", count: 4 },
      { id: "video", count: 1 },
      { id: "shorts", count: 9 },
    ]);
    expect(counts.map((s) => [s.id, s.count])).toEqual([
      ["image", 5],
      ["video", 5],
    ]);
    expect(studioCounts(undefined)).toEqual([]);
  });

  it("names each studio as the studios do", () => {
    const titles = new Set(Object.values(studios).flatMap((c) => (c && typeof c === "object" && "title" in c ? [(c as { title: string }).title] : [])));
    for (const s of STUDIO_FILTERS.filter((s) => s.id !== "apps")) expect(titles, s.label).toContain(s.label);
  });
});

describe("Reuse settings from the Library", () => {
  const g = (feature: string, op = "t2i") => ({ id: "r1", feature, kind: "image" as const, op: op as never });

  it("opens the studio that made the run, with it loaded", () => {
    expect(reuseHrefFor(g("image"))).toBe("/image?reuse=r1");
    expect(reuseHrefFor(g("edit", "edit"))).toBe("/edit?reuse=r1");
    expect(reuseHrefFor(g("motion:dolly"))).toBe("/video?reuse=r1");
    expect(reuseHrefFor(g("lipsync"))).toBe("/lipsync?reuse=r1");
    expect(reuseHrefFor(g("character:abc"))).toBe("/image?reuse=r1");
    expect(reuseHrefFor(g("app:app-headshot"))).toBe("/apps/app-headshot?reuse=r1");
  });

  it("isn't offered where the page wouldn't load it", () => {
    for (const f of ["audio", "upscale", "fps-boost", "shorts", "upload", "transcribe"]) expect(reuseHrefFor(g(f)), f).toBeNull();
    expect(reuseHrefFor(g("edit", "inpaint"))).toBeNull();
    for (const id of TOOL_APP_IDS) expect(reuseHrefFor(g(`app:${id}`))).toBeNull();
  });

  it("a failed run's Open goes to the studio that reads it, else the Library", () => {
    expect(failedRunHref(g("image"))).toBe("/image?reuse=r1");
    for (const f of ["audio", "upscale", "katana", "dub", "image-to-3d"]) expect(failedRunHref(g(f)), f).toBe("/library");
    expect(failedRunHref(g("edit", "inpaint"))).toBe("/library");
    for (const id of TOOL_APP_IDS) expect(failedRunHref(g(`app:${id}`))).toBe("/library");
  });

  it("knows every app that is a tool of its own", () => {
    expect([...TOOL_APP_IDS].sort()).toEqual(APPS.filter((a) => a.tool).map((a) => a.id).sort());
  });
});

describe("arrow keys between cards", () => {
  const box = (left: number, top: number, width = 100, height = 100): CardBox => ({ left, top, width, height });

  it("moves across and down a grid", () => {
    // Two rows of three.
    const grid = [box(0, 0), box(110, 0), box(220, 0), box(0, 110), box(110, 110), box(220, 110)];
    expect(nextCard(grid, 0, "right")).toBe(1);
    expect(nextCard(grid, 1, "down")).toBe(4);
    expect(nextCard(grid, 4, "up")).toBe(1);
    expect(nextCard(grid, 3, "left")).toBe(2); // the end of a row: the card before it
    expect(nextCard(grid, 2, "right")).toBe(3);
    expect(nextCard(grid, 5, "right")).toBe(-1);
    expect(nextCard(grid, 0, "up")).toBe(-1);
  });

  it("follows masonry columns by where the cards sit, not their order", () => {
    // Column one: 0 (tall), 1; column two: 2, 3, 4 (short ones).
    const masonry = [box(0, 0, 100, 250), box(0, 260), box(110, 0, 100, 80), box(110, 90, 100, 80), box(110, 180, 100, 80)];
    expect(nextCard(masonry, 2, "down")).toBe(3);
    expect(nextCard(masonry, 1, "right")).toBe(4);
    expect(nextCard(masonry, 0, "right")).toBe(3);
  });

  it("goes to the next and previous in a list", () => {
    const list = [box(0, 0, 600, 60), box(0, 62, 600, 60), box(0, 124, 600, 60)];
    expect(nextCard(list, 0, "down")).toBe(1);
    expect(nextCard(list, 1, "right")).toBe(2);
    expect(nextCard(list, 1, "left")).toBe(0);
  });
});

describe("long-press", () => {
  it("fires after a held touch, and the touch's click is then ignored once", () => {
    vi.useFakeTimers();
    const onPress = vi.fn();
    const p = createLongPress(onPress);
    p.down(10, 10, "touch");
    expect(p.active()).toBe(true);
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(onPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onPress).toHaveBeenCalledOnce();
    expect(p.consume()).toBe(true);
    expect(p.consume()).toBe(false);
  });

  it("is not a press when the finger moves (a scroll), lifts early, or it's a mouse", () => {
    vi.useFakeTimers();
    const onPress = vi.fn();
    const p = createLongPress(onPress);
    p.down(10, 10, "touch");
    p.move(10, 30);
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    p.down(10, 10, "touch");
    p.end();
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    p.down(10, 10, "mouse");
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onPress).not.toHaveBeenCalled();
    expect(p.consume()).toBe(false);
    // A small wobble is still a press.
    p.down(10, 10, "touch");
    p.move(14, 13);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onPress).toHaveBeenCalledOnce();
  });
});

describe("Delete for good, with a moment to undo", () => {
  it("sends the deletes once the wait is over, and not before", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const q = createDeleteLater({ send });
    q.schedule(["a", "b"]);
    expect([...q.waiting()]).toEqual(["a", "b"]);
    vi.advanceTimersByTime(DELETE_WAIT_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledWith(["a", "b"], false);
    expect(q.waiting().size).toBe(0);
  });

  it("Undo keeps them; Undo after they went does nothing", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const q = createDeleteLater({ send });
    const t = q.schedule(["a"]);
    expect(q.undo(t)).toBe(true);
    vi.advanceTimersByTime(DELETE_WAIT_MS * 2);
    expect(send).not.toHaveBeenCalled();
    const t2 = q.schedule(["b"]);
    vi.advanceTimersByTime(DELETE_WAIT_MS);
    expect(q.undo(t2)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });

  it("leaving the page sends everything still waiting at once, and only once", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const onChange = vi.fn();
    const q = createDeleteLater({ send, onChange });
    q.schedule(["a"]);
    q.schedule(["b", "c"]);
    q.flush();
    expect(send.mock.calls).toEqual([
      [["a"], true],
      [["b", "c"], true],
    ]);
    vi.advanceTimersByTime(DELETE_WAIT_MS * 2);
    q.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalled();
  });
});

describe("the selection bar's Retry and Compare", () => {
  const run = (status: string, extra: object = {}) => ({ status, deletedAt: null, movedTo: undefined, moving: undefined, feature: "image", ...extra }) as never;

  it("retries failed and canceled runs only", () => {
    expect(retryable(run("failed"))).toBe(true);
    expect(retryable(run("canceled"))).toBe(true);
    expect(retryable(run("succeeded"))).toBe(false);
    expect(retryable(run("failed", { deletedAt: 1 }))).toBe(false);
    expect(retryable(run("failed", { movedTo: "x" }))).toBe(false);
  });

  it("stops at the first refusal and says how many went", async () => {
    const sent: number[] = [];
    const refusal = Object.assign(new Error("You have 5 runs going"), { status: 429 });
    const out = await retryInTurn([1, 2, 3, 4], async (n) => {
      if (n === 3) throw refusal;
      sent.push(n);
    });
    expect(out).toEqual({ sent: 2, error: refusal });
    expect(sent).toEqual([1, 2]);
    expect(await retryInTurn([1, 2], async () => {})).toEqual({ sent: 2 });
  });

  it("compares exactly two finished pictures, older first", () => {
    const pic = (createdAt: number, kind = "image", status = "succeeded") => ({ createdAt, status, outputs: [{ kind, url: `/f/${createdAt}` }] }) as never;
    const a = pic(2);
    const b = pic(1);
    expect(compareSides([a, b])).toEqual([b, a]);
    expect(compareSides([a])).toBeNull();
    expect(compareSides([a, b, pic(3)])).toBeNull();
    expect(compareSides([a, pic(1, "video")])).toBeNull();
    expect(compareSides([a, pic(1, "image", "failed")])).toBeNull();
  });
});

describe("the Library viewer's close and the address", () => {
  const base = { leaving: false, at: { pathname: "/library", search: "?open=g1" }, pathname: "/library", openId: "g1" };
  it("changes the address only for a close asked for while this result is the address", () => {
    expect(viewerOwnsAddress(base)).toBe(true);
    // A hand-off or Reuse followed from it: the next page's address stays.
    expect(viewerOwnsAddress({ ...base, how: "leave" })).toBe(false);
    expect(viewerOwnsAddress({ ...base, leaving: true })).toBe(false);
    // Unmounted unasked (the page hidden by a navigation).
    expect(viewerOwnsAddress({ ...base, how: "hidden" })).toBe(false);
    // The address already moved on (Animate: /video?image=…).
    expect(viewerOwnsAddress({ ...base, at: { pathname: "/video", search: "?image=x" } })).toBe(false);
    expect(viewerOwnsAddress({ ...base, at: { pathname: "/library", search: "?open=g2" } })).toBe(false);
    expect(viewerOwnsAddress({ ...base, openId: null })).toBe(false);
  });

  const click = (over: Partial<React.MouseEvent> = {}) => ({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over }) as React.MouseEvent;

  it("a step opened in a new tab or window is not a leave, so a later Escape still clears the address", () => {
    expect(isPlainClick(click())).toBe(true);
    for (const over of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) expect(isPlainClick(click(over))).toBe(false);
    // Every hand-off in the viewer says "leave" only on a plain click.
    const steps = fs.readFileSync(path.join(process.cwd(), "src/components/nav/next-steps.tsx"), "utf8");
    expect(steps).toMatch(/onClick=\{\(e\) => isPlainClick\(e\) && onNavigate\?\.\(\)\}/);
    expect(steps).not.toMatch(/onClick=\{onNavigate\}/);
    const viewer = fs.readFileSync(path.join(process.cwd(), "src/components/studio/viewer.tsx"), "utf8");
    expect(viewer).toMatch(/onClick=\{\(e\) => isPlainClick\(e\) && leave\(\)\}/);
    // A modifier click followed by Escape: no leave was told, so the asked close owns the address.
    let leaving = false;
    const onNavigate = () => (leaving = true);
    const e = click({ ctrlKey: true });
    if (isPlainClick(e)) onNavigate();
    expect(viewerOwnsAddress({ ...base, leaving })).toBe(true);
  });

  it("a stale leave gives the next open a fresh viewer, and a leave to this same page gives focus back", () => {
    const lib = fs.readFileSync(path.join(process.cwd(), "src/components/library-view.tsx"), "utf8");
    expect(lib).toMatch(/if \(leaving\.current\) setViewerKey\(\(k\) => k \+ 1\);/);
    expect(lib.match(/<Viewer\s+key=\{viewerKey\}/g)?.length).toBe(2);
    const viewer = fs.readFileSync(path.join(process.cwd(), "src/components/studio/viewer.tsx"), "utf8");
    expect(viewer).toMatch(/window\.location\.pathname === leftFrom\.current\) giveFocusBack\(\);/);
    // A same-studio hand-off redraws the studio: the focus left on nothing goes to its composer.
    const studio = fs.readFileSync(path.join(process.cwd(), "src/components/studio/studio-page.tsx"), "utf8");
    expect(studio).toMatch(/if \(!at \|\| at === document\.body\) document\.querySelector<HTMLElement>\("\[data-composer\] textarea"\)\?\.focus\(\{ preventScroll: true \}\);\s+\}\);\s+return \(\) => cancelAnimationFrame\(id\);\s+\}, \[start\.epoch\]\);/);
  });
});
