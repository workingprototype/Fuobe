/**
 * Home's lead tile (the first screen's biggest, top left): what is new on Fuobe. It turns through the newest covers
 * (HOME_COVER_VARIANTS of the last NEWS_DAYS, newest first) and the latest release, the model that leads Home. Each
 * browser keeps which of them it has seen and when (localStorage, LEAD_SEEN_KEY), so a returning visitor starts on
 * what they haven't seen yet. Pure and free of the catalog: the server builds the slides (home-showcase.ts homeLead),
 * and the tile (src/components/home/bento-lead.tsx) orders them for the visitor in the browser.
 */
import { NEWS_DAYS, shortDate } from "@/lib/home-news";
import { DAY_MS, isoDay, type HomeCoverVariant } from "@/lib/home-rotation";
import { isNewSince, type NewClock } from "@/lib/new-badge";

/**
 * The most covers the tile shows; how long a cover's clip plays at most (ms) and how long its still shows when its clip
 * can't play; how many of the release's pictures show each time it comes round, each for how long (ms; the next time,
 * the pictures after them); how long a slide is on screen before it counts as seen; how many days a seen release waits
 * behind what is new; how many slides the browser remembers. Every slide is on screen for a few seconds, so the tile
 * keeps changing.
 */
export const LEAD = {
  covers: 6,
  clipMs: 4500,
  stillMs: 3500,
  releasePictures: 2,
  releaseEvery: 2500,
  seenMs: 2000,
  releaseRestDays: 3,
  remember: 100,
} as const;

/** The browser's record of what this visitor has seen: slide key -> the last time (ms) it showed for LEAD.seenMs. */
export const LEAD_SEEN_KEY = "fuobe.home.seen";

/** A picture in its copies: AVIF where the browser takes it, JPEG where not (`fallback`: the img's own src). */
export interface LeadStill {
  avif: { src: string; w: number }[];
  jpeg: { src: string; w: number }[];
  fallback: string;
}

/** What the tile's link says while a slide is on screen: its words, its place and its name for a screen reader. */
export interface LeadWords {
  /** The tile's key for this slide in the browser's record (LEAD_SEEN_KEY). */
  key: string;
  href: string;
  label: string;
  /** The pill at the top: "New · 8 Dec", "New · Day 0", or the model's name once it is past its first 30 days. */
  chip: string;
  /** The line over the title: what it is ("Camera motion", "Effect", "App"; the release's model). */
  meta: string;
  title: string;
  /** A short line under the title: what the cover shows. */
  line?: string;
  cta: string;
}

/** A new cover: its still (the frame it rests on), then its clip (the widest copy there is) from `start` s. */
export interface LeadCover extends LeadWords {
  kind: "cover";
  still: LeadStill;
  clip?: string;
  start: number;
}

/**
 * The latest release: its own pictures (the first screen's release pictures, home-bento.ts), fading one into the next,
 * LEAD.releasePictures of them each time it comes round.
 */
export interface LeadRelease extends LeadWords {
  kind: "release";
}

export type LeadSlide = LeadCover | LeadRelease;

/** A cover's key: its still's file name (the preset and the day it was made), so a new cover of the same preset is new. */
export const coverKey = (v: Pick<HomeCoverVariant, "cover">) => `cover:${/([^/?]+)\.[a-z0-9]+(?:\?|$)/.exec(v.cover.poster)?.[1] ?? v.cover.poster}`;
/** The release's key: its model, so the next release is new. */
export const releaseKey = (modelId: string) => `release:${modelId}`;

/**
 * The covers the tile shows on `day` (a UTC day number): the ones added in the NEWS_DAYS up to it, newest first (of two
 * on one day, the one listed later), one per preset (its newest), at most LEAD.covers.
 */
export function newestCovers<V extends HomeCoverVariant>(variants: readonly V[], day: number, max: number = LEAD.covers): V[] {
  const seen = new Set<string>();
  return variants
    .map((v, i) => ({ v, i, d: isoDay(v.added) }))
    .filter(({ d }) => Number.isFinite(d) && d <= day && d > day - NEWS_DAYS)
    .sort((a, b) => b.d - a.d || b.i - a.i)
    .map(({ v }) => v)
    .filter((v) => !seen.has(v.id) && !!seen.add(v.id))
    .slice(0, max);
}

/** A cover's pill: the day it came in ("New · 8 Dec"). */
export const coverChip = (added: string) => `New · ${shortDate(added)}`;

/** The release's pill while it is new (its first 30 days: new-badge.ts). */
export const RELEASE_CHIP = "New · Day 0";

/**
 * The release's pill and the line over its title at `at`: "New · Day 0" over its name for its first 30 days, then its
 * name in the pill and what it is (`kind`, such as "Image model") over the title.
 */
export function releaseWords(r: { released: string; name: string; kind: string }, at: NewClock): { chip: string; meta: string; isNew: boolean } {
  const isNew = isNewSince(r.released, at);
  return isNew ? { chip: RELEASE_CHIP, meta: r.name, isNew } : { chip: r.name, meta: r.kind, isNew };
}

/** The visitor's record of what they have seen (slide key -> ms). */
export type LeadSeen = Record<string, number>;

/** The record as the browser kept it: anything that isn't a key with a time in it counts as never seen. */
export function readSeen(raw: string | null | undefined): LeadSeen {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const out: LeadSeen = {};
  for (const [k, t] of Object.entries(data)) if (typeof t === "number" && Number.isFinite(t) && t > 0 && k.length <= 200) out[k] = t;
  return out;
}

/** The record with `key` seen at `at`, keeping the LEAD.remember most recent. */
export function noteSeen(seen: LeadSeen, key: string, at: number, max: number = LEAD.remember): LeadSeen {
  const all = Object.entries({ ...seen, [key]: at }).sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(all.slice(0, max));
}

/** The order everyone gets first (the server's, and a first visit's): the newest cover, the release, the other covers. */
export function firstOrder(covers: readonly string[], release: string): string[] {
  return covers.length ? [covers[0], release, ...covers.slice(1)] : [release];
}

/**
 * The order the tile turns in for this visitor (keys), at `now`: the covers they haven't seen, newest first; then the
 * release, unless they saw it in the last LEAD.releaseRestDays; then the rest, the one seen longest ago first. A visitor
 * with nothing on record (a first visit, or storage they can't keep) gets firstOrder.
 */
export function leadOrder(covers: readonly string[], release: string, seen: LeadSeen, now: number): string[] {
  if (!Object.keys(seen).length) return firstOrder(covers, release);
  const unseen = covers.filter((k) => !seen[k]);
  const restUntil = now - LEAD.releaseRestDays * DAY_MS;
  const releaseFirst = !seen[release] || seen[release] <= restUntil;
  const rest = [...covers.filter((k) => seen[k]), ...(releaseFirst ? [] : [release])]
    .map((k, i) => ({ k, i }))
    .sort((a, b) => seen[a.k] - seen[b.k] || a.i - b.i)
    .map(({ k }) => k);
  return [...unseen, ...(releaseFirst ? [release] : []), ...rest];
}

/** The slide after `key` in `order`, round again after the last. */
export const nextIn = (order: readonly string[], key: string) => order[(order.indexOf(key) + 1) % order.length];
