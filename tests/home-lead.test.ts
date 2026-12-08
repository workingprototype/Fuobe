import fs from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MODELS, getPreset } from "@/lib/catalog";
import { HOME_COVER_VARIANTS } from "@/lib/home-cover-variants";
import {
  LEAD,
  LEAD_SEEN_KEY,
  RELEASE_CHIP,
  coverChip,
  coverKey,
  firstOrder,
  leadOrder,
  newestCovers,
  nextIn,
  noteSeen,
  readSeen,
  releaseKey,
  releaseWords,
  type LeadCover,
  type LeadSeen,
  type LeadSlide,
} from "@/lib/home-lead";
import { NEWS_DAYS } from "@/lib/home-news";
import { DAY_MS, dayIso, isoDay, type HomeCoverVariant } from "@/lib/home-rotation";
import { NEW_DAYS } from "@/lib/new-badge";
import { presetClipCopies, variantHdFiles } from "@/lib/preset-hd";

/*
 * Home's lead tile (src/lib/home-lead.ts, homeLead in src/lib/home-showcase.ts, BentoLead in
 * src/components/home/bento-lead.tsx): the newest covers and the latest release, ordered for each visitor by what their
 * browser has seen. Every check holds for any list of covers (HOME_COVER_VARIANTS grows by itself every day).
 */

vi.mock("next/cache", () => ({ cacheLife: () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const { HOME_RELEASE, homeLead, homeShowcase, presetHref } = await import("@/lib/home-showcase");
const { BENTO_HREFS } = await import("@/lib/home-bento");
const { RELEASE_TITLES } = await import("@/lib/release-day");
const { BentoLead } = await import("@/components/home/bento-lead");

const root = process.cwd();
const exists = (url: string) => (fs.statSync(path.join(root, "public", url.split("?")[0]), { throwIfNoEntry: false })?.size ?? 0) > 0;
const versioned = /^\/[^?]+\?v=[0-9a-f]{8}$/;

/** A made-up cover of a real preset, added on `added`, its files named by the day (none of them exists). */
const fake = (id: string, added: string, n = 0): HomeCoverVariant => {
  const name = `${id}-${added.replaceAll("-", "")}${n ? `-${n}` : ""}`;
  return { id, added, caption: `Cover ${n} of ${id}`, cover: { poster: `/previews/presets/variants/${name}.jpg?v=0123abcd`, video: `/previews/presets/variants/${name}.mp4?v=4567cdef` } };
};
/** Presets of every kind with covers on Home: a motion, an effect, an app. */
const IDS = ["motion-crash-zoom-in", "effect-nature-bloom", "app-outfit-swap", "motion-double-dolly", "effect-lens-flare", "effect-dirty-lens", "motion-dolly-in", "effect-wind-to-face"];
const DAY = isoDay("2026-12-09");
const day = (d: number) => dayIso(DAY + d);

describe("the lead tile's covers", () => {
  it("are the ones added in the last NEWS_DAYS, newest first, one per preset, at most six", () => {
    expect(NEWS_DAYS).toBe(14);
    expect(LEAD.covers).toBe(6);
    const list = [
      fake(IDS[0], day(-NEWS_DAYS)), // a day too old
      fake(IDS[1], day(-NEWS_DAYS + 1)), // the oldest day in
      fake(IDS[2], day(-3)),
      fake(IDS[3], day(-1)),
      fake(IDS[4], day(-1)), // the same day, listed later: newer
      fake(IDS[5], day(1)), // tomorrow's: not yet
      fake(IDS[3], day(0), 2), // the same preset again, newer: it alone stays
    ];
    expect(newestCovers(list, DAY).map((v) => `${v.id} ${v.added}`)).toEqual([`${IDS[3]} ${day(0)}`, `${IDS[4]} ${day(-1)}`, `${IDS[2]} ${day(-3)}`, `${IDS[1]} ${day(-NEWS_DAYS + 1)}`]);
    // At most six, the newest.
    const many = IDS.map((id, i) => fake(id, day(-i)));
    expect(newestCovers(many, DAY).map((v) => v.id)).toEqual(IDS.slice(0, 6));
    expect(newestCovers([], DAY)).toEqual([]);
    expect(newestCovers([fake(IDS[0], "not a day")], DAY)).toEqual([]);
  });

  it("each show the preset's name and kind, the cover's line and day, its still and its widest clip, and open its preset", () => {
    const list = [fake("motion-crash-zoom-in", day(-1)), fake("effect-nature-bloom", day(0)), fake("app-outfit-swap", day(-2))];
    list[1].cover.rest = { src: list[1].cover.poster, at: 3.5, from: 0.4 };
    const slides = homeLead(DAY, list);
    const covers = slides.filter((x): x is LeadCover => x.kind === "cover");
    expect(covers.map((c) => c.meta)).toEqual(["Effect", "Camera motion", "App"]);
    for (const c of covers) {
      const v = list.find((x) => coverKey(x) === c.key)!;
      const name = getPreset(v.id)!.name;
      expect(c.title).toBe(name);
      expect(c.line).toBe(v.caption);
      expect(c.chip).toBe(coverChip(v.added));
      expect(c.href).toBe(presetHref(v.id));
      expect(c.cta).toBe("Try it now");
      expect(c.label).toBe(`${name}, new ${c.meta.toLowerCase()}: ${v.caption}. Try it now`);
      // The widest copy of its clip (the 1024 px one), from the frame its loop starts at, over the still it rests on.
      expect(c.clip).toBe(presetClipCopies(v.cover.video!).at(-1)!.src);
      expect(c.clip).toMatch(/\/variants\/hd\/1024\//);
      expect(c.start).toBe(v.cover.rest?.from ?? 0);
      expect(c.still.fallback).toBe(v.cover.rest?.src ?? v.cover.poster);
      expect(c.still.avif.map((a) => a.w)).toEqual([320, 640, 1024]);
      expect(c.still.jpeg.map((a) => a.w)).toEqual([320, 512, 640, 1024]);
    }
    expect(coverChip("2026-12-08")).toBe("New · 8 Dec");
    // A cover for a preset the catalog doesn't have is left out.
    expect(homeLead(DAY, [fake("effect-no-such-preset", day(0))]).map((x) => x.kind)).toEqual(["release"]);
  });

  it("come first, with the release second, and the release alone when none is new", () => {
    const list = IDS.map((id, i) => fake(id, day(-i)));
    const slides = homeLead(DAY, list);
    expect(slides.map((x) => x.kind)).toEqual(["cover", "release", "cover", "cover", "cover", "cover", "cover"]);
    expect(slides.filter((x) => x.kind === "cover").map((x) => x.key)).toEqual(newestCovers(list, DAY).map(coverKey));
    expect(new Set(slides.map((x) => x.key)).size).toBe(slides.length);
    expect(homeLead(DAY, []).map((x) => x.kind)).toEqual(["release"]);
    expect(homeLead(DAY + NEWS_DAYS + 5, list).map((x) => x.kind)).toEqual(["release"]);
  });

  it("name only published files, with their versions, on every day a real cover is in", () => {
    const days = [...new Set(HOME_COVER_VARIANTS.map((v) => isoDay(v.added)))];
    for (const d of days) {
      for (const c of homeLead(d).filter((x): x is LeadCover => x.kind === "cover")) {
        const files = [...c.still.avif, ...c.still.jpeg].map((a) => a.src).concat(c.still.fallback, c.clip ? [c.clip] : []);
        for (const f of files) {
          expect(f, f).toMatch(versioned);
          expect(exists(f), f).toBe(true);
        }
      }
    }
    // Every copy a cover's still and clip has is one the lead tile may ask for (preset-hd.ts makes them all).
    for (const v of HOME_COVER_VARIANTS) for (const f of [v.cover.poster, ...(v.cover.video ? [v.cover.video] : [])].flatMap(variantHdFiles)) expect(exists(f), f).toBe(true);
  });
});

describe("the lead tile's release", () => {
  const model = MODELS.find((m) => m.id === HOME_RELEASE.modelId)!;
  const release = (d: number) => homeLead(d, []).find((x) => x.kind === "release")!;
  const released = isoDay(HOME_RELEASE.released);

  it("says New · Day 0 over its name for its first 30 days, then its name, and what it is over the title", () => {
    for (const d of [released, released + 1, released + NEW_DAYS - 1]) {
      const r = release(d);
      expect([r.chip, r.meta], dayIso(d)).toEqual([RELEASE_CHIP, HOME_RELEASE.name]);
      expect(r.label).toBe(`${HOME_RELEASE.name}, new: try it now`);
    }
    for (const d of [released + NEW_DAYS, released + 90]) {
      const r = release(d);
      expect([r.chip, r.meta], dayIso(d)).toEqual([HOME_RELEASE.name, "Image model"]);
      expect(r.label).toBe(`${HOME_RELEASE.name}: try it now`);
      expect(`${r.chip} ${r.meta} ${r.label}`).not.toMatch(/\b(old|older|was new|no longer)\b/i);
    }
    expect(model.kind).toBe("image");
    expect(releaseWords({ released: "2026-11-10", name: "X", kind: "Image model" }, null)).toEqual({ chip: "X", meta: "Image model", isNew: false });
  });

  it("shares the tile like a cover: a few of its pictures each time round, the next ones the time after", () => {
    // Every slide is on screen for a few seconds, so the tile keeps changing.
    expect(LEAD.releasePictures * LEAD.releaseEvery).toBeLessThanOrEqual(5000);
    expect(LEAD.releasePictures).toBeGreaterThan(1);
    expect(LEAD.clipMs).toBeLessThanOrEqual(5000);
    expect(LEAD.stillMs).toBeLessThanOrEqual(4000);
    expect(bento.release.slides.length).toBeGreaterThan(LEAD.releasePictures);
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/home/bento-lead.tsx"), "utf8");
    expect(src).toMatch(/turns=\{order\.length > 1 \? LEAD\.releasePictures : undefined\}/);
    expect(src).toMatch(/from=\{relFrom\}/);
  });

  it("keeps its pictures, title and link as the release tile has them", () => {
    const r = release(released + 1);
    expect(r.key).toBe(releaseKey(HOME_RELEASE.modelId));
    expect(r.href).toBe(BENTO_HREFS.release);
    expect(r.title).toBe(RELEASE_TITLES.later);
    expect(r.cta).toBe("Try it now");
  });
});

describe("the order each visitor sees", () => {
  const covers = ["cover:a", "cover:b", "cover:c"];
  const rel = "release:m";
  const NOW = Date.parse("2026-12-09T12:00:00Z");
  const ago = (days: number) => NOW - days * DAY_MS;

  it("is the newest cover, then the release, then the rest on a first visit, and the release alone without covers", () => {
    expect(firstOrder(covers, rel)).toEqual(["cover:a", rel, "cover:b", "cover:c"]);
    expect(leadOrder(covers, rel, {}, NOW)).toEqual(firstOrder(covers, rel));
    expect(leadOrder([], rel, {}, NOW)).toEqual([rel]);
    expect(leadOrder([], rel, { [rel]: ago(0.1) }, NOW)).toEqual([rel]);
  });

  it("puts what the visitor hasn't seen first, newest first, then the release unless seen in the last 3 days, then the least recently seen", () => {
    // Saw the newest cover an hour ago and the release yesterday: the two unseen covers, then the rest by when.
    expect(leadOrder(covers, rel, { "cover:a": ago(1 / 24), [rel]: ago(1) }, NOW)).toEqual(["cover:b", "cover:c", rel, "cover:a"]);
    // The release seen four days ago comes right after what is unseen.
    expect(leadOrder(covers, rel, { "cover:a": ago(1 / 24), [rel]: ago(4) }, NOW)).toEqual(["cover:b", "cover:c", rel, "cover:a"]);
    expect(leadOrder(covers, rel, { "cover:a": ago(0.5), "cover:b": ago(2), [rel]: ago(4) }, NOW)).toEqual(["cover:c", rel, "cover:b", "cover:a"]);
    expect(leadOrder(covers, rel, { "cover:a": ago(0.5), "cover:b": ago(2), [rel]: ago(1) }, NOW)).toEqual(["cover:c", "cover:b", rel, "cover:a"]);
    // Everything seen: the release first if it has rested 3 days, then the one seen longest ago.
    const all = { "cover:a": ago(0.2), "cover:b": ago(0.4), "cover:c": ago(0.3) };
    expect(leadOrder(covers, rel, { ...all, [rel]: ago(3.5) }, NOW)).toEqual([rel, "cover:b", "cover:c", "cover:a"]);
    expect(leadOrder(covers, rel, { ...all, [rel]: ago(0.25) }, NOW)).toEqual(["cover:b", "cover:c", rel, "cover:a"]);
    // A visitor whose record holds only older covers: every cover is new to them, then the release (unseen).
    expect(leadOrder(covers, rel, { "cover:gone": ago(20) }, NOW)).toEqual([...covers, rel]);
    // Every key once, whatever the record.
    for (const seen of [{}, all, { [rel]: ago(1) }, { "cover:b": ago(9) }] as LeadSeen[]) expect([...leadOrder(covers, rel, seen, NOW)].sort()).toEqual([...covers, rel].sort());
  });

  it("reads a broken or foreign record as nothing seen", () => {
    for (const raw of [null, undefined, "", "not json", "[1,2]", "null", "42", '"x"', "{"]) expect(readSeen(raw), String(raw)).toEqual({});
    expect(readSeen(JSON.stringify({ "cover:a": 5, "cover:b": "5", "cover:c": null, "cover:d": -1, "cover:e": 1e400, [rel]: NOW }))).toEqual({ "cover:a": 5, [rel]: NOW });
    expect(leadOrder(covers, rel, readSeen("{oops"), NOW)).toEqual(firstOrder(covers, rel));
    expect(LEAD_SEEN_KEY).toBe("fuobe.home.seen");
  });

  it("keeps the most recent hundred slides in the record", () => {
    let seen = {};
    for (let i = 0; i < 130; i++) seen = noteSeen(seen, `cover:${i}`, NOW + i);
    expect(Object.keys(seen)).toHaveLength(LEAD.remember);
    expect(LEAD.remember).toBe(100);
    expect(seen).toHaveProperty("cover:129");
    expect(seen).not.toHaveProperty("cover:29");
    expect(noteSeen({ "cover:a": 1 }, "cover:a", 9)).toEqual({ "cover:a": 9 });
  });

  it("turns round after the last slide", () => {
    expect(nextIn(["a", "b", "c"], "a")).toBe("b");
    expect(nextIn(["a", "b", "c"], "c")).toBe("a");
    expect(nextIn(["a"], "a")).toBe("a");
  });
});

const bento = (await homeShowcase()).bento;

describe("the lead tile in the page", () => {
  const release = { slides: bento.release.slides, every: bento.release.every, fade: bento.release.fade, released: bento.release.released };
  const list = HOME_COVER_VARIANTS.length ? HOME_COVER_VARIANTS : [];
  const newest = Math.max(...list.map((v) => isoDay(v.added)));
  const slides: LeadSlide[] = Number.isFinite(newest) ? homeLead(newest) : homeLead(DAY, IDS.slice(0, 3).map((id) => fake(id, day(0))));
  const render = (s: LeadSlide[]) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(BentoLead, { slides: s, release, sizes: "100vw" })));
  const decode = (t: string) => t.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

  it("is one link whose place, name and words are the slide's on screen", () => {
    expect(slides.length).toBeGreaterThan(1);
    // Each slide in turn as the one on screen (the tile renders the slide its order starts on).
    for (let i = 0; i < slides.length; i++) {
      const order = [...slides.slice(i), ...slides.slice(0, i)];
      const html = render(order);
      const x = order[0];
      const links = [...html.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
      expect(links).toHaveLength(1);
      expect(decode(/href="([^"]+)"/.exec(links[0])![1])).toBe(x.href);
      expect(decode(/aria-label="([^"]+)"/.exec(links[0])![1])).toBe(x.label);
      expect(links[0]).toContain('data-tile="release"');
      // Its words are hidden from a screen reader (the link's name says them) and never announced as they change.
      expect(html).not.toMatch(/aria-live/);
      const words = decode(html.replace(/<[^>]+>/g, "|"))
        .split("|")
        .map((w) => w.trim())
        .filter(Boolean);
      const title = x.kind === "release" ? RELEASE_TITLES.later : x.title;
      expect(words).toEqual([x.chip, x.meta, title, ...(x.line ? [x.line] : []), x.cta]);
      // Only the slide on screen has its picture in the HTML; nothing plays before the page has loaded.
      expect(html.match(/<img\b/g)).toHaveLength(1);
      expect(html).not.toMatch(/<video\b/);
      expect([...html.matchAll(/data-slide="([^"]+)"[^>]*data-on="true"/g)].map((m) => m[1])).toEqual([x.key]);
    }
  });

  it("moves only while the first screen does, never under reduced motion, and keeps its words out of the way of its picture", () => {
    const css = fs.readFileSync(path.join(root, "src", "components", "home", "home-bento.css"), "utf8");
    const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    // Under reduced motion: no fade between slides or into a clip, the words don't rise, and the release's pictures rest.
    expect(reduced).toMatch(/\.hb-lead-slide\[data-on\],\s*\.hb-lead-clip \{\s*transition: none;/);
    expect(reduced).toMatch(/\.hb-bento \.hb-release-slide \.hb-fill,[\s\S]*\.hb-bento \.hb-copy,\s*\.hb-bento \.hb-new-badge,[\s\S]*animation: none !important/);
    // The release's pictures close in only while their slide shows.
    expect(css).toContain(".hb-bento .hb-lead-slide:not([data-on], [data-prev]) .hb-release-slide .hb-fill {\n  animation: none;");
    // The island turns only on the first screen's own switch (usePlay: off under reduced motion, Save-Data, Pause
    // previews, off screen and in a hidden tab), and loads a clip only once that switch has been on.
    const src = fs.readFileSync(path.join(root, "src", "components", "home", "bento-lead.tsx"), "utf8");
    expect(src).toContain("const play = usePlay();");
    expect(src).toContain("if (play && !armed) setArmed(true);");
    expect(src).toMatch(/run=\{play && k === cur\}/);
    expect(src).toMatch(/load=\{armed\}/);
  });
});
