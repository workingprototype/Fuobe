/**
 * The presets a visitor keeps close in this browser (favourites, recently used) and the address a gallery writes so Back
 * returns to the same view. Pure, so the gallery, the composer's picker and the tests share it.
 */

export const FAVOURITE_PRESETS = "fuobe.favouritePresets";
export const RECENT_PRESETS = "fuobe.recentPresets";

/** The gallery tab of a visitor's favourites (shown first, only when there is one). */
export const FAVOURITES_TAB = "Favourites";

/** The tab a gallery shows: Favourites with none left in it is All. */
export function shownTab(tab: string, favourites: number): string {
  return tab === FAVOURITES_TAB && !favourites ? "All" : tab;
}

/** How many recently used presets are kept. */
export const RECENT_MAX = 12;

/** A preset hearted (newest first) or un-hearted. */
export function toggleFavourite(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [id, ...list];
}

/** A preset used in a run: first in the list, kept once, at most `max`. */
export function pushRecentPreset(list: readonly string[], id: string, max = RECENT_MAX): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

/** The items the ids name, in the ids' order; ids this list doesn't have (another gallery's, a removed preset) are left out. */
export function pickIn<T extends { id: string }>(ids: readonly string[], items: readonly T[]): T[] {
  if (!ids.length) return [];
  const by = new Map(items.map((it) => [it.id, it]));
  return ids.flatMap((id) => by.get(id) ?? []);
}

/** A gallery's view from its address: the category tab (any name; the gallery checks it) and the search. */
export function galleryFrom(search: string): { category: string | null; q: string } {
  const p = new URLSearchParams(search);
  return { category: p.get("category"), q: p.get("q") ?? "" };
}

/**
 * The address's query once the gallery shows `category` and `q`: "All" and an empty search leave their parameter out;
 * the address's other parameters stay. "" when nothing is left, else "?…".
 */
export function galleryQuery(search: string, category: string, q: string): string {
  const p = new URLSearchParams(search);
  if (category && category !== "All") p.set("category", category);
  else p.delete("category");
  const words = q.trim();
  if (words) p.set("q", words);
  else p.delete("q");
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** The index of the card an arrow key moves to in a grid of `count` cards with `cols` columns; the same index at an edge. */
export function gridStep(index: number, key: string, count: number, cols: number): number {
  const c = Math.max(1, cols);
  const next =
    key === "ArrowRight" ? index + 1 : key === "ArrowLeft" ? index - 1 : key === "ArrowDown" ? index + c : key === "ArrowUp" ? index - c : key === "Home" ? 0 : key === "End" ? count - 1 : index;
  return next < 0 || next >= count ? index : next;
}
