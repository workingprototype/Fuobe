import { describe, expect, it, vi } from "vitest";
import { getPreset } from "@/lib/catalog";
import { HOME_COVER_VARIANTS } from "@/lib/home-cover-variants";
import { featuredBand } from "@/lib/preset-featured";
import {
  DAY_MS,
  FRESH_DAYS,
  apart,
  dayIso,
  dayLife,
  dayRow,
  isoDay,
  poolWindow,
  seededShuffle,
  utcDay,
  type HomeCoverVariant,
  type RowSpec,
} from "@/lib/home-rotation";

// homeShowcase() is kept with "use cache" and cacheLife, which only a Next render reads.
vi.mock("next/cache", () => ({ cacheLife: () => {} }));
const { HOME_TOP_BAND, homeDay, homeRowSpecs } = await import("@/lib/home-showcase");

/*
 * Home's rows change by the UTC day (src/lib/home-rotation.ts): the same rows all day for everyone, other rows the next
 * day, a new cover first for its first days and the lead items right after, no id twice, and the page made again at midnight.
 */

const DAY = isoDay("2026-12-04");
/** Three years of days from DAY. */
const DAYS = Array.from({ length: 3 * 365 }, (_, i) => DAY + i);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
const ids = (items: readonly { id: string }[]) => items.map((it) => it.id);
const category = (id: string) => getPreset(id)?.category ?? id;

describe("the UTC day", () => {
  it("counts days from 1970 in UTC, and reads and writes them as YYYY-MM-DD", () => {
    expect(utcDay(Date.parse("2026-12-04T00:00:00Z"))).toBe(DAY);
    expect(utcDay(Date.parse("2026-12-04T23:59:59.999Z"))).toBe(DAY);
    expect(utcDay(Date.parse("2026-12-05T00:00:00Z"))).toBe(DAY + 1);
    expect(dayIso(DAY)).toBe("2026-12-04");
    expect(isoDay(dayIso(DAY + 400))).toBe(DAY + 400);
  });

  it("keeps a render until the next UTC midnight, and lets the old one go a minute after", () => {
    const at = (iso: string) => dayLife(Date.parse(iso));
    expect(at("2026-12-04T00:00:00Z").revalidate).toBe(86_400);
    expect(at("2026-12-04T18:00:00Z").revalidate).toBe(6 * 3600);
    expect(at("2026-12-04T23:30:00Z")).toEqual({ revalidate: 1800, expire: 1860 });
    // Right before midnight: a minute at least, and never an expire under five minutes (it would leave the prerender).
    expect(at("2026-12-04T23:59:59Z")).toEqual({ revalidate: 60, expire: 300 });
    for (let t = Date.parse("2026-12-04T00:00:00Z"); t < Date.parse("2026-12-05T00:00:00Z"); t += 7 * 60_000 + 13_000) {
      const { revalidate, expire } = dayLife(t);
      expect(expire).toBeGreaterThan(revalidate);
      expect(expire).toBeGreaterThanOrEqual(300);
      // It ends at the next midnight (within the second it rounds up to), or a minute after the render right before one.
      const end = t + revalidate * 1000;
      const midnight = (utcDay(t) + 1) * DAY_MS;
      if (revalidate > 60) expect(end - midnight).toBeGreaterThanOrEqual(0);
      if (revalidate > 60) expect(end - midnight).toBeLessThan(1000);
      else expect(midnight - t).toBeLessThanOrEqual(60_000);
    }
  });
});

describe("the day's pick", () => {
  it("shuffles the same way for the same seed, and every item stays", () => {
    const items = Array.from({ length: 30 }, (_, i) => `p${i}`);
    expect(seededShuffle(items, "a:1")).toEqual(seededShuffle(items, "a:1"));
    expect(seededShuffle(items, "a:1")).not.toEqual(seededShuffle(items, "a:2"));
    expect([...seededShuffle(items, "a:1")].sort()).toEqual([...items].sort());
  });

  it("shows no pool id twice in a run of days, and two days side by side never share one", () => {
    for (const [n, k] of [
      [55, 20],
      [24, 9],
      [8, 2],
      [10, 2],
      [21, 8],
      [6, 3],
      [5, 2],
    ]) {
      const pool = Array.from({ length: n }, (_, i) => `p${i}`);
      const run = Math.floor(n / k);
      for (const day of DAYS) {
        const today = poolWindow(pool, k, day, "row");
        expect(today).toHaveLength(k);
        expect(new Set(today).size).toBe(k);
        expect(today).toEqual(poolWindow(pool, k, day, "row"));
        const yesterday = poolWindow(pool, k, day - 1, "row");
        expect(sameSet(today, yesterday), `${n}/${k} on ${day}`).toBe(false);
        // Inside a run (not its first day) the two days share nothing (a pool of just two days may share one).
        if (day % run !== 0 && n !== 2 * k) expect(today.filter((id) => yesterday.includes(id)), `${n}/${k} on ${day}`).toEqual([]);
      }
    }
  });

  it("keeps alike items apart whenever that can be done, in the order given otherwise", () => {
    const kind = (s: string) => s[0];
    expect(apart(["a1", "a2", "b1", "b2"], kind)).toEqual(["a1", "b1", "a2", "b2"]);
    expect(apart(["a1", "a2", "a3", "b1", "b2"], kind)).toEqual(["a1", "b1", "a2", "b2", "a3"]);
    // The one before the first counts too.
    expect(apart(["a1", "b1"], kind, "a")).toEqual(["b1", "a1"]);
    // Can't be done: as close as it gets, nothing lost.
    expect(apart(["a1", "a2", "a3", "b1"], kind)).toEqual(["a1", "b1", "a2", "a3"]);
    // Random rows: never two alike side by side when no kind has more than half.
    const kinds = "abcde";
    for (let s = 0; s < 300; s++) {
      const items = seededShuffle(Array.from({ length: 20 }, (_, i) => `${kinds[(i * 7 + s) % (2 + (s % 4))]}${i}`), `t${s}`);
      const counts = new Map<string, number>();
      for (const it of items) counts.set(it[0], (counts.get(it[0]) ?? 0) + 1);
      const out = apart(items, kind);
      expect([...out].sort()).toEqual([...items].sort());
      if (Math.max(...counts.values()) <= Math.ceil(items.length / 2)) for (let i = 1; i < out.length; i++) expect(out[i][0], out.join()).not.toBe(out[i - 1][0]);
    }
  });
});

describe("a row by the day", () => {
  const item = (id: string) => ({ id, caption: `Caption of ${id}` });
  const spec: RowSpec<ReturnType<typeof item>> = {
    row: "test",
    lead: ["l1", "l2"].map(item),
    pool: Array.from({ length: 30 }, (_, i) => item(`p${i}`)),
    show: 10,
    top: 3,
    withVariant: (it, v) => ({ ...it, caption: v.caption }),
  };
  const kind = (id: string) => (id.startsWith("l") ? "lead" : `k${Number(id.slice(1)) % 3}`);
  const rank = (id: string) => (id.startsWith("p") && Number(id.slice(1)) < 8 ? 0 : 1);

  it("keeps its lead items first, fills the rest from the pool, each id once, the best-ranked right after the lead", () => {
    for (const day of DAYS.slice(0, 60)) {
      const row = dayRow(spec, day, kind, rank);
      expect(row).toHaveLength(10);
      expect(ids(row).slice(0, 2)).toEqual(["l1", "l2"]);
      expect(new Set(ids(row)).size).toBe(10);
      expect(ids(row).slice(2, 5).every((id) => rank(id) === 0)).toBe(true);
      expect(ids(row).slice(5).every((id) => rank(id) === 1)).toBe(true);
      for (let i = 3; i < 5; i++) expect(kind(row[i].id)).not.toBe(kind(row[i - 1].id));
      for (let i = 6; i < 10; i++) expect(kind(row[i].id)).not.toBe(kind(row[i - 1].id));
    }
  });

  it("is the same all day and different the next", () => {
    expect(dayRow(spec, DAY, kind, rank)).toEqual(dayRow(spec, DAY, kind, rank));
    for (const day of DAYS) expect(sameSet(ids(dayRow(spec, day, kind, rank)), ids(dayRow(spec, day + 1, kind, rank))), `${day}`).toBe(false);
  });

  it("shows a new cover first for its first days, then lets it take turns with the preset's own", () => {
    const cover = { poster: "/previews/presets/variants/p20-b.jpg?v=00000000", video: "/previews/presets/variants/p20-b.mp4?v=00000000" };
    const v: HomeCoverVariant = { id: "p20", cover, caption: "A second look", added: dayIso(DAY + 10) };
    const lead: HomeCoverVariant = { id: "l2", cover, caption: "A new lead look", added: dayIso(DAY + 10) };
    const withV = { ...spec, variants: [v, lead] };
    // Not before its day.
    expect(dayRow(withV, DAY + 9, kind, rank)).toEqual(dayRow(spec, DAY + 9, kind, rank));
    for (let d = DAY + 10; d < DAY + 10 + FRESH_DAYS; d++) {
      const row = dayRow(withV, d, kind, rank);
      expect(row).toHaveLength(10);
      // The row opens on its new covers (a lead's too), then its other lead items.
      expect(row[0]).toEqual({ id: "l2", caption: "A new lead look", cover });
      expect(row[1]).toEqual({ id: "p20", caption: "A second look", cover });
      expect(row[2].id).toBe("l1");
      expect(ids(row).filter((id) => id === "p20")).toHaveLength(1);
    }
    // After its first days: back in the pool, on some days with the new cover and on others with its own.
    const later = DAYS.slice(40).map((d) => dayRow(withV, d, kind, rank).find((it) => it.id === "p20")).filter((it) => it !== undefined);
    expect(later.some((it) => it.cover)).toBe(true);
    expect(later.some((it) => !it.cover)).toBe(true);
    expect(dayRow(withV, DAY + 40, kind, rank).find((it) => it.id === "l2")?.cover).toBeUndefined();
  });

  it("ignores a cover for an id the row doesn't have", () => {
    const stray: HomeCoverVariant = { id: "elsewhere", cover: { poster: "/x.jpg?v=00000000" }, caption: "Stray", added: dayIso(DAY) };
    expect(dayRow({ ...spec, variants: [stray] }, DAY, kind, rank)).toEqual(dayRow(spec, DAY, kind, rank));
  });
});

describe("Home's rows", () => {
  // Read by id only here.
  const rows = homeRowSpecs() as unknown as Record<keyof ReturnType<typeof homeRowSpecs>, RowSpec<{ id: string }>>;

  it("open each row on its new covers, then its lead items, and fill it whole every day, each id once on the page", () => {
    for (const day of DAYS.slice(0, 120)) {
      const fresh = new Set(HOME_COVER_VARIANTS.filter((v) => isoDay(v.added) <= day && day < isoDay(v.added) + FRESH_DAYS).map((v) => v.id));
      const home = homeDay(day);
      for (const [name, items] of [
        ["effects", home.effects.map((r) => r.card)],
        ["motions", home.motions.map((r) => r.card)],
        ["reveals", home.reveals.map((r) => r.card)],
        ["beforeAfter", home.beforeAfter],
      ] as const) {
        const spec = rows[name];
        expect(items, name).toHaveLength(spec.show);
        const opening = ids(items).filter((id) => fresh.has(id));
        expect(ids(items).slice(0, opening.length), name).toEqual(opening);
        const leads = ids(spec.lead).filter((id) => !fresh.has(id));
        expect(ids(items).slice(opening.length, opening.length + leads.length), name).toEqual(leads);
      }
      const all = [...home.effects, ...home.motions, ...home.reveals].map((r) => r.card.id).concat(ids(home.beforeAfter));
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it("take turns only with premium covers, whatever a hand-picked list holds", () => {
    for (const spec of Object.values(rows)) for (const { id } of spec.pool) expect(featuredBand(id), id).toBeLessThanOrEqual(HOME_TOP_BAND);
  });

  it("are the same all day and a different mix the next, in every row", () => {
    expect(JSON.stringify(homeDay(DAY))).toBe(JSON.stringify(homeDay(DAY)));
    for (const name of ["effects", "motions", "reveals", "beforeAfter"] as const) {
      let before = ids(dayRow(rows[name], DAYS[0] - 1, category, featuredBand));
      for (const day of DAYS) {
        const today = ids(dayRow(rows[name], day, category, featuredBand));
        expect(sameSet(today, before), `${name} on ${dayIso(day)}`).toBe(false);
        before = today;
      }
    }
    const [a, b] = [homeDay(DAY), homeDay(DAY + 1)];
    expect(a.effects.map((r) => r.card.id)).not.toEqual(b.effects.map((r) => r.card.id));
    expect(a.motions.map((r) => r.card.id)).not.toEqual(b.motions.map((r) => r.card.id));
  });

  it("opens every row on first-band covers where it is widest", () => {
    // Effects' first six, Camera motions' first twelve, the six beside the before/after and its first two pairs.
    const firsts = { effects: 6, motions: 12, reveals: 6, beforeAfter: 2 } as const;
    for (const day of DAYS.slice(0, 200)) {
      for (const name of ["effects", "motions", "reveals", "beforeAfter"] as const) {
        const list = ids(dayRow(rows[name], day, category, featuredBand));
        for (const id of list.slice(0, firsts[name])) expect(featuredBand(id), `${name} ${dayIso(day)}: ${id}`).toBe(0);
      }
    }
  });

  it("never sets two of a kind side by side after the lead items", () => {
    for (const day of DAYS) {
      for (const name of ["effects", "motions", "reveals", "beforeAfter"] as const) {
        const list = ids(dayRow(rows[name], day, category, featuredBand));
        const from = rows[name].lead.length;
        for (let i = from + 1; i < list.length; i++) expect(category(list[i]), `${name} ${dayIso(day)}: ${list[i - 1]}, ${list[i]}`).not.toBe(category(list[i - 1]));
      }
    }
  });
});
