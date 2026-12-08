import { describe, expect, it, vi } from "vitest";
import { getPreset, MODELS } from "@/lib/catalog";
import { PRESET_ADDED } from "@/lib/catalog-added.generated";
import { HOME_COVER_VARIANTS } from "@/lib/home-cover-variants";
import { HOME_RELEASE } from "@/lib/home-release";
import { modelHref } from "@/lib/palette-index";
import { NEWS_DAYS, NEWS_MAX, NEWS_MIN, newsColumns, newThisWeek, shortDate, type NewsItem } from "@/lib/home-news";
import { dayIso, isoDay } from "@/lib/home-rotation";
import { addedOn, NAV_ENTRIES } from "@/lib/nav-model";
import { thumbOf } from "@/lib/preset-cards";
import { featuredBand } from "@/lib/preset-featured";

vi.mock("next/cache", () => ({ cacheLife: () => {} }));
const { HOME_TOP_BAND, homeDay, newsCandidates } = await import("@/lib/home-showcase");

/*
 * Home's "New this week" (src/lib/home-news.ts): what came into the catalog in the last two weeks, newest first, and no
 * strip at all when too little came in.
 */

const DAY = isoDay("2026-12-04");
const item = (n: number, added: string): NewsItem => ({ href: `/x/${n}`, name: `Item ${n}`, kind: "Effect", added });

describe("New this week", () => {
  it("shows what came in over the last two weeks, newest first, the same day in the order given", () => {
    const items = [item(1, "2026-11-25"), item(2, "2026-12-03"), item(3, "2026-11-21"), item(4, "2026-12-03"), item(5, "2026-11-20")];
    expect(newThisWeek(items, DAY).map((i) => i.href)).toEqual(["/x/2", "/x/4", "/x/1", "/x/3"]);
    // The window: today and the 13 days before it; nothing from the future.
    expect(newThisWeek([...items, item(6, "2026-12-05")], DAY).map((i) => i.href)).not.toContain("/x/6");
    expect(NEWS_DAYS).toBe(14);
  });

  it("shows nothing at all with fewer than three, and eight at most, one per link", () => {
    expect(newThisWeek([item(1, "2026-12-01"), item(2, "2026-12-02")], DAY)).toEqual([]);
    expect(newThisWeek([item(1, "2026-12-01"), item(1, "2026-12-02"), item(2, "2026-12-02")], DAY)).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => item(i, "2026-12-01"));
    expect(newThisWeek(many, DAY)).toHaveLength(NEWS_MAX);
    expect(newThisWeek(many.slice(0, NEWS_MIN), DAY)).toHaveLength(NEWS_MIN);
    expect(newThisWeek([item(1, "not a date"), item(2, "2026-12-01"), item(3, "2026-12-01")], DAY)).toEqual([]);
  });

  it("lays out only full rows where it's a grid: two a row (two rows at most) from sm, three or four from lg", () => {
    expect(newsColumns(3)).toEqual({ sm: { cols: 2, show: 2 }, lg: { cols: 3, show: 3 } });
    expect(newsColumns(4)).toEqual({ sm: { cols: 2, show: 4 }, lg: { cols: 4, show: 4 } });
    expect(newsColumns(5)).toEqual({ sm: { cols: 2, show: 4 }, lg: { cols: 4, show: 4 } });
    expect(newsColumns(6)).toEqual({ sm: { cols: 2, show: 4 }, lg: { cols: 3, show: 6 } });
    expect(newsColumns(7)).toEqual({ sm: { cols: 2, show: 4 }, lg: { cols: 3, show: 6 } });
    expect(newsColumns(8)).toEqual({ sm: { cols: 2, show: 4 }, lg: { cols: 4, show: 8 } });
    for (let n = NEWS_MIN; n <= NEWS_MAX; n++) {
      const { sm, lg } = newsColumns(n);
      expect(sm.show % sm.cols).toBe(0);
      expect(lg.show % lg.cols).toBe(0);
      expect(lg.show).toBeGreaterThanOrEqual(3);
    }
  });

  it("writes its day short", () => {
    expect(shortDate("2026-12-03")).toBe("3 Dec");
    expect(shortDate("2027-01-21")).toBe("21 Jan");
  });

  it("reads its candidates from the catalog: each with a day, a link and its still or its kind's icon", () => {
    const all = newsCandidates();
    expect(all.length).toBeGreaterThan(50);
    for (const n of all) {
      expect(n.added, n.href).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(n.href, n.name).toMatch(/^\//);
      expect(!!n.thumb || !!n.icon, n.href).toBe(true);
      if (n.thumb) expect(n.thumb).toMatch(/^\/previews\/[^?]+\?v=[0-9a-f]{8}$/);
    }
    // Presets only with a premium cover.
    for (const n of all.filter((x) => ["App", "Effect", "Camera motion"].includes(x.kind))) {
      const id = n.href.startsWith("/apps/") ? n.href.slice(6) : n.href.split("=")[1];
      expect(getPreset(id), id).toBeDefined();
      expect(featuredBand(id), id).toBeLessThanOrEqual(HOME_TOP_BAND);
      expect(n.added).toBe(PRESET_ADDED[id]);
    }
    // Studios and tools on their New badge's first day.
    for (const e of NAV_ENTRIES.filter((x) => x.newUntil && x.kind === "studio" && !x.visibility)) {
      expect(all.find((n) => n.href === e.href)?.added, e.id).toBe(addedOn(e));
    }
    // A preset's new cover on Home on its day, with its own still, linking to its preset.
    for (const v of HOME_COVER_VARIANTS) {
      const n = all.find((x) => x.kind === "New cover" && x.added === v.added && x.name === getPreset(v.id)?.name);
      expect(n, v.id).toBeDefined();
      expect(n!.href, v.id).toContain(v.id);
      expect(n!.thumb, v.id).toBe(thumbOf(v.cover.rest?.src ?? v.cover.poster));
    }
    // Open models on the day they went live (ModelDef.added), the newest release on its release day.
    const models = all.filter((x) => x.kind.endsWith(" model"));
    expect(models.length).toBeGreaterThan(20);
    for (const n of models) {
      const m = MODELS.find((x) => modelHref(x) === n.href && x.name === n.name)!;
      expect(n.added, n.href).toBe(m.id === HOME_RELEASE.modelId ? HOME_RELEASE.released : m.added);
    }
  });

  it("shows on Home only on days with enough news", () => {
    const all = newsCandidates();
    const days = [...new Set(all.map((n) => isoDay(n.added)))];
    const busy = days.find((d) => all.filter((n) => isoDay(n.added) <= d && isoDay(n.added) > d - NEWS_DAYS).length >= NEWS_MIN)!;
    expect(busy, "some day had news").toBeDefined();
    const news = homeDay(busy).news;
    expect(news.length).toBeGreaterThanOrEqual(NEWS_MIN);
    for (const n of news) expect(isoDay(n.added), `${n.href} on ${dayIso(busy)}`).toBeLessThanOrEqual(busy);
    // A day long after everything: none.
    expect(homeDay(isoDay("2040-01-01")).news).toEqual([]);
  });
});
