import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HOME_COVER_VARIANTS } from "@/lib/home-cover-variants";
import { coverFiles, dayIso, isoDay } from "@/lib/home-rotation";
import { variantHdFiles } from "@/lib/preset-hd";

// homeShowcase() is kept with "use cache" and cacheLife, which only a Next render reads.
vi.mock("next/cache", () => ({ cacheLife: () => {} }));
const { HOME_CAPTION_MAX, homeRowSpecs } = await import("@/lib/home-showcase");

/*
 * The covers added to Home's rows after a preset's own (src/lib/home-cover-variants.ts), against the rows and the files
 * in public/: a cover for a preset no row has, or one listed without its files, fails here rather than as a broken card.
 */

const root = process.cwd();
const file = (url: string) => path.join(root, "public", url);
/** The first 8 hex digits of the sha256 of these files, one after another: what a cover URL's ?v= is. */
const versionOf = (...files: string[]) => {
  const hash = createHash("sha256");
  for (const f of files) hash.update(fs.readFileSync(f));
  return hash.digest("hex").slice(0, 8);
};
const VERSIONED = /^(\/previews\/presets\/variants\/[a-z0-9-]+\.(?:jpg|mp4))\?v=([0-9a-f]{8})$/;
const thumb = (still: string) => still.replace(/\/([^/]+)$/, "/thumbs/$1");

/** Every file a cover added later has: its published files (coverFiles) and their larger copies (src/lib/preset-hd.ts). */
const allFiles = (c: (typeof HOME_COVER_VARIANTS)[number]["cover"]) => {
  const copied = [c.poster, ...(c.rest ? [c.rest.src] : []), ...(c.video ? [c.video] : [])].flatMap(variantHdFiles);
  return [...new Set([...coverFiles(c), ...copied])];
};

/** The ids each captioned row may show a variant for: its lead items and its pool. */
const rowIds = () => {
  const rows = homeRowSpecs();
  return new Set([rows.effects, rows.motions, rows.reveals].flatMap((r) => [...r.lead, ...r.pool].map((it) => it.id)));
};

describe("a cover's files", () => {
  it("are each still with its small copy, and its clip, once each and without versions", () => {
    expect(coverFiles({ poster: "/previews/presets/variants/a.jpg?v=00000000", video: "/previews/presets/variants/a.mp4?v=11111111" })).toEqual([
      "/previews/presets/variants/a.jpg",
      "/previews/presets/variants/thumbs/a.jpg",
      "/previews/presets/variants/a.mp4",
    ]);
    const still = "/previews/presets/variants/b.jpg?v=00000000";
    expect(coverFiles({ poster: still, video: "/previews/presets/variants/b.mp4?v=1", rest: { src: still, at: 3.5, from: 0.5 } })).toHaveLength(3);
  });
});

describe("Home's added covers", () => {
  it("are each for a preset in one of Home's rows, at most one a day for each", () => {
    const ids = rowIds();
    for (const v of HOME_COVER_VARIANTS) expect(ids.has(v.id), v.id).toBe(true);
    const days = HOME_COVER_VARIANTS.map((v) => `${v.id} ${v.added}`);
    expect(new Set(days).size).toBe(days.length);
  });

  it("each have a day and a short line", () => {
    for (const v of HOME_COVER_VARIANTS) {
      expect(dayIso(isoDay(v.added)), v.id).toBe(v.added);
      expect(v.caption.trim().length, v.id).toBeGreaterThan(0);
      expect(v.caption.length, v.id).toBeLessThanOrEqual(HOME_CAPTION_MAX.card);
    }
  });

  it("each have their files and their larger copies, versioned by all their contents and kept light", () => {
    for (const v of HOME_COVER_VARIANTS) {
      const { poster, video, rest } = v.cover;
      for (const still of [poster, ...(rest ? [rest.src] : [])]) {
        const m = VERSIONED.exec(still);
        expect(m, still).not.toBeNull();
        // Made over the still, its small copy and its larger copies (tests/preset-hd.test.ts checks those), in that order.
        expect(variantHdFiles(still), still).toHaveLength(5);
        expect(m![2], still).toBe(versionOf(file(m![1]), file(thumb(m![1])), ...variantHdFiles(still).map(file)));
        expect(fs.statSync(file(m![1])).size, still).toBeLessThanOrEqual(120_000);
        expect(fs.statSync(file(thumb(m![1]))).size, still).toBeLessThanOrEqual(40_000);
      }
      expect(video, v.id).toBeDefined();
      const m = VERSIONED.exec(video!);
      expect(m, video).not.toBeNull();
      expect(variantHdFiles(video!), video).toHaveLength(2);
      expect(m![2], video).toBe(versionOf(file(m![1]), ...variantHdFiles(video!).map(file)));
      expect(fs.statSync(file(m![1])).size, video).toBeLessThanOrEqual(400_000);
      if (rest) expect(rest.from, v.id).toBeLessThanOrEqual(rest.at);
      for (const f of allFiles(v.cover)) expect(fs.existsSync(file(f)), f).toBe(true);
    }
  });

  it("leave no file in public/previews/presets/variants that none of them names", () => {
    const named = new Set(HOME_COVER_VARIANTS.flatMap((v) => allFiles(v.cover)));
    const dir = path.join(root, "public", "previews", "presets", "variants");
    const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.(jpg|avif|mp4)$/.test(f)) : [];
    expect(files.map((f) => `/previews/presets/variants/${f.replaceAll("\\", "/")}`).filter((u) => !named.has(u))).toEqual([]);
  });
});
