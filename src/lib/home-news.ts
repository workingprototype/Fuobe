/**
 * Home's "New this week": what came into the catalog in the last days (open models, presets, studios and tools, and
 * presets' new covers on Home), newest first. Pure: the day comes in (home-rotation.ts utcDay), so the server's render and the tests agree.
 */
import { isoDay } from "@/lib/home-rotation";

/** How far back it looks, the fewest it shows (fewer: no strip at all), and the most. */
export const NEWS_DAYS = 14;
export const NEWS_MIN = 3;
export const NEWS_MAX = 8;

export interface NewsItem {
  /** The link, which is also its key: one item per page. */
  href: string;
  name: string;
  /** What it is, in a word or two ("Effect", "Video model", "Studio"). */
  kind: string;
  /** The day it came in, YYYY-MM-DD (UTC). */
  added: string;
  /** Its cover's small still, when it has one. */
  thumb?: string;
  /** Else an icon: a model's kind ("image", "video", "audio", "model3d"), or a page's own icon in the navigation. */
  icon?: string;
}

/**
 * The items added in the NEWS_DAYS up to `day`, newest first (on the same day, in the order given), one per link, at most
 * NEWS_MAX; none at all when fewer than NEWS_MIN came in, so the strip never shows half empty.
 */
export function newThisWeek(items: readonly NewsItem[], day: number): NewsItem[] {
  const seen = new Set<string>();
  const fresh = items
    .map((it, i) => ({ it, i, d: isoDay(it.added) }))
    .filter(({ d }) => Number.isFinite(d) && d <= day && d > day - NEWS_DAYS)
    .sort((a, b) => b.d - a.d || a.i - b.i)
    .map(({ it }) => it)
    .filter((it) => !seen.has(it.href) && !!seen.add(it.href));
  return fresh.length >= NEWS_MIN ? fresh.slice(0, NEWS_MAX) : [];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "3 Dec". */
export function shortDate(iso: string): string {
  const [, month, day] = iso.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

/**
 * How the strip lays out where it's a grid, so every row it shows is full and it stays short: two a row from sm (two rows
 * at most), three or four from lg (whichever shows more, four on a tie), and how many items fit those full rows. A phone
 * scrolls all of them.
 */
export function newsColumns(n: number): { sm: { cols: number; show: number }; lg: { cols: number; show: number } } {
  const full = (cols: number) => ({ cols, show: Math.floor(n / cols) * cols });
  const sm = { cols: Math.min(2, n), show: Math.min(full(Math.min(2, n)).show, 4) };
  const lg = n < 3 ? full(n) : [full(4), full(3)].reduce((a, b) => (b.show > a.show ? b : a));
  return { sm, lg };
}
