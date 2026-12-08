/**
 * Home's rows change every day: each keeps its lead items and fills the rest from its pool, picked by the UTC day, so
 * every visitor sees the same rows that day. Pure: the day comes in as a number (utcDay), so the server's render and
 * the tests give the same answer for the same day.
 */

export const DAY_MS = 86_400_000;
/** How many days a new cover variant shows first in its row. */
export const FRESH_DAYS = 7;

/** The UTC day a time falls on, counted from 1 January 1970. */
export const utcDay = (ms: number) => Math.floor(ms / DAY_MS);
/** A day as "YYYY-MM-DD" (UTC). */
export const dayIso = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** A "YYYY-MM-DD" date as its UTC day. */
export const isoDay = (iso: string) => utcDay(Date.parse(`${iso}T00:00:00Z`));

/**
 * How long a render made at `now` stays the day's: until the next UTC midnight (`revalidate`, at least a minute), and
 * then for a minute more at most (`expire`, never under five, the least a prerender keeps), after which the next visit
 * waits for the new day's render instead of seeing the old one.
 */
export function dayLife(now: number): { revalidate: number; expire: number } {
  const revalidate = Math.max(60, Math.ceil(((utcDay(now) + 1) * DAY_MS - now) / 1000));
  return { revalidate, expire: Math.max(revalidate + 60, 300) };
}

/** A cover other than the preset's own, in the same files a cover has: its still, its clip and the frame it rests on. */
export interface HomeCover {
  poster: string;
  video?: string;
  rest?: { src: string; at: number; from: number };
}

/** A cover's files, as paths under public/ without their versions: each still with its 320 px copy in thumbs/ next to it (thumbOf), and its clip. */
export function coverFiles(c: HomeCover): string[] {
  const bare = (url: string) => url.split("?")[0];
  const stills = [c.poster, ...(c.rest ? [c.rest.src] : [])].map(bare);
  const files = [...stills.flatMap((s) => [s, s.replace(/\/([^/]+)$/, "/thumbs/$1")]), ...(c.video ? [bare(c.video)] : [])];
  return [...new Set(files)];
}

/** A second (or third) cover for a preset in a row, from the day it was added ("YYYY-MM-DD"). */
export interface HomeCoverVariant {
  id: string;
  cover: HomeCover;
  caption: string;
  added: string;
}

/** A row's item: a preset id with what the row shows for it (a caption, or a before/after's tags). */
export interface RowItem {
  id: string;
}

/** One day's item: the row's own, with the variant cover it shows that day, if any. */
export type DayItem<T extends RowItem> = T & { cover?: HomeCover };

export interface RowSpec<T extends RowItem> {
  /** The row's name: it seeds its picks, so two rows never move together. */
  row: string;
  /** Shown every day, in this order, after any new cover in its first days. */
  lead: readonly T[];
  /** The rest of the row comes from here. */
  pool: readonly T[];
  /** How many items the row shows. */
  show: number;
  /** How many of the day's picks come from the pool's best-ranked ids (rank 0), right after the lead items. */
  top?: number;
  /** Covers added later, for ids in `lead` or `pool`. */
  variants?: readonly HomeCoverVariant[];
  /** What a variant's caption becomes in this row's item (a row of captions: `{ ...item, caption }`). */
  withVariant?: (item: T, v: HomeCoverVariant) => T;
}

/** A 32-bit hash of a string (FNV-1a). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A seeded generator of numbers in [0, 1) (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The items in an order of the seed's own (Fisher–Yates). */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const next = random(hash(seed));
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** How many days back a pick looks to be sure it differs from the day before's (which differed from the one before…). */
const LOOKBACK = 16;

/**
 * The pool's ids for one day, `k` of them. The days go in runs as long as the pool holds `k` new ids for each: a run's
 * deck is the pool shuffled by the run's number, and its days take it `k` at a time, so no id shows twice in a run and
 * two days side by side share none. Where a run's first day would show the same ids as the day before (the last of the
 * run before), one of them makes way for one the next day doesn't show.
 */
export function poolWindow(ids: readonly string[], k: number, day: number, seed: string): string[] {
  const n = ids.length;
  if (k <= 0 || n === 0) return [];
  if (k >= n) return seededShuffle(ids, `${seed}:${day}`);
  const run = Math.max(1, Math.floor(n / k));
  let prev: string[] | undefined;
  for (let d = day - LOOKBACK; d <= day; d++) {
    const r = Math.floor(d / run);
    const deck = seededShuffle(ids, `${seed}:${r}`);
    const at = (d - r * run) * k;
    let today = deck.slice(at, at + k);
    const before = prev;
    if (before && today.every((id) => before.includes(id))) {
      // Past the next day's ids first, then before today's, the next day's last of all.
      const others = [...deck.slice(at + 2 * k), ...deck.slice(0, at), ...deck.slice(at + k, at + 2 * k)];
      today = [...today.slice(0, -1), others.find((id) => !before.includes(id))!];
    }
    prev = today;
  }
  return prev!;
}

/**
 * Items in an order where no two alike sit side by side wherever that can be done: each place takes the first item
 * left (in the given order) that differs from the one before it and still leaves an order without two alike for the
 * rest. `prev`: what the item before the first is like (the row's last lead).
 */
export function apart<T>(items: readonly T[], alike: (item: T) => string, prev?: string): T[] {
  const left = [...items];
  const out: T[] = [];
  let last = prev;
  while (left.length) {
    const counts = new Map<string, number>();
    for (const it of left) counts.set(alike(it), (counts.get(alike(it)) ?? 0) + 1);
    // With m left after this one, following one alike `a`: a kind can be kept apart if it has at most ceil(m/2) of
    // them, or floor(m/2) when it's `a`'s own kind (it can't come first).
    const keepsApart = (a: string) => {
      const m = left.length - 1;
      for (const [kind, c] of counts) {
        const count = kind === a ? c - 1 : c;
        if (count > (kind === a ? Math.floor(m / 2) : Math.ceil(m / 2))) return false;
      }
      return true;
    };
    let i = left.findIndex((it) => alike(it) !== last && keepsApart(alike(it)));
    if (i < 0) i = left.findIndex((it) => alike(it) !== last);
    if (i < 0) i = 0;
    const [it] = left.splice(i, 1);
    out.push(it);
    last = alike(it);
  }
  return out;
}

/**
 * A row as it shows on `day`: any variant cover in its first FRESH_DAYS (newest first, a lead's with it), then its other
 * lead items, then the day's pick from the pool: `top` of them from its best-ranked ids (`rank` 0), the rest from the
 * others. Premium first
 * (`rank`: the lower the better), and within a rank no two alike side by side. An id shows once; an older variant
 * takes its turn with the preset's own cover, by the day.
 */
export function dayRow<T extends RowItem>(
  spec: RowSpec<T>,
  day: number,
  alike: (id: string) => string,
  rank: (id: string) => number = () => 0,
): DayItem<T>[] {
  const variants = (spec.variants ?? []).filter((v) => isoDay(v.added) <= day && [...spec.lead, ...spec.pool].some((it) => it.id === v.id));
  const fresh = variants.filter((v) => day < isoDay(v.added) + FRESH_DAYS).sort((a, b) => b.added.localeCompare(a.added) || a.id.localeCompare(b.id));
  const freshOf = (id: string) => fresh.find((v) => v.id === id);
  const shown = (item: T, v: HomeCoverVariant | undefined): DayItem<T> => (v ? { ...(spec.withVariant ? spec.withVariant(item, v) : item), cover: v.cover } : item);

  const lead = spec.lead.slice(0, spec.show).map((it) => shown(it, freshOf(it.id)));
  const taken = new Set(lead.map((it) => it.id));
  const slots = Math.max(0, spec.show - lead.length);
  const first: DayItem<T>[] = [];
  for (const v of fresh) {
    const item = spec.pool.find((it) => it.id === v.id);
    if (!item || taken.has(v.id) || first.length >= slots) continue;
    taken.add(v.id);
    first.push(shown(item, v));
  }

  // Each tier's window for the day, past the ids already shown; short of them, the tier's ids after it in the pool's order.
  const poolIds = [...new Set(spec.pool.map((it) => it.id))];
  const top = Math.min(spec.top ?? 0, slots);
  const tiers = top > 0 ? [poolIds.filter((id) => rank(id) === 0), poolIds.filter((id) => rank(id) !== 0)] : [poolIds];
  const sizes = top > 0 ? [top, slots - top] : [slots];
  // Fresh variants take their places from the last tier's share first.
  let short = first.length;
  const wanted = [...sizes].reverse().map((k) => {
    const cut = Math.min(k, short);
    short -= cut;
    return k - cut;
  }).reverse();
  const itemOf = (id: string) => {
    const item = spec.pool.find((it) => it.id === id)!;
    const older = variants.filter((v) => v.id === id && !fresh.includes(v));
    const turn = hash(`${spec.row}:${id}:${day}`) % (older.length + 1);
    return shown(item, turn ? older[turn - 1] : undefined);
  };
  // The row opens on its new covers (newest first), then its other lead items in their order.
  const freshRank = (it: DayItem<T>) => fresh.indexOf(freshOf(it.id)!);
  const newest = [...lead.filter((it) => freshOf(it.id)), ...first].sort((a, b) => freshRank(a) - freshRank(b));
  const out: DayItem<T>[] = [...newest, ...lead.filter((it) => !freshOf(it.id))];
  // A tier's ids in its order, but no kind more than half of what it takes (and the kind of the item before it, at most
  // half of the rest), so they can be kept apart; then best-ranked first, each apart from the one before it.
  const take = (ids: string[], n: number) => {
    const last = out.at(-1);
    const before = last && alike(last.id);
    const left = ids.filter((x) => !taken.has(x));
    const count = new Map<string, number>();
    const fits = left.filter((id) => {
      const kind = alike(id);
      const c = count.get(kind) ?? 0;
      if (c >= (kind === before ? Math.floor(n / 2) : Math.max(1, Math.floor(n / 2)))) return false;
      count.set(kind, c + 1);
      return true;
    });
    const chosen = [...fits, ...left.filter((id) => !fits.includes(id))].slice(0, n);
    for (const id of chosen) taken.add(id);
    const items = chosen.map(itemOf).map((it, i) => ({ it, i, r: rank(it.id) })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.it);
    out.push(...apart(items, (it) => alike(it.id), before));
  };
  tiers.forEach((ids, t) => {
    const order = poolWindow(ids, sizes[t], day, `${spec.row}:${t}`);
    take([...order, ...ids.filter((id) => !order.includes(id))], wanted[t]);
  });
  // A tier short of ids: the rest of the pool fills its places, so the row is always full.
  take(poolIds, spec.show - out.length);
  return out;
}
