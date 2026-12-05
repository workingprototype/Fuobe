/** Small rules behind Faceless and Explainer pages: renames, a Like shown at once, and a removed source put back. */

/** A removed item put back where it was (at the end when the list got shorter); null when the list is full again. */
export function putBackAt<T>(list: readonly T[], at: number, item: T, max: number): T[] | null {
  if (list.length >= max) return null;
  const i = Math.max(0, Math.min(at, list.length));
  return [...list.slice(0, i), item, ...list.slice(i)];
}

/** The name a rename saves: the trimmed words, or null (nothing saved, the old name stays) when blank or unchanged. */
export function renameTo(typed: string, current: string): string | null {
  const v = typed.trim();
  return v && v !== current ? v : null;
}

type Liked = { id: string; favorite: boolean };

const likeCards = <T extends Liked>(list: readonly T[], id: string, favorite: boolean): T[] | null =>
  list.some((c) => c.id === id && c.favorite !== favorite) ? list.map((c) => (c.id === id ? { ...c, favorite } : c)) : null;

/**
 * A cached Faceless answer with one episode's Like changed: a list of episode cards (Explainer's history), a channel
 * with its episodes, or one episode's view. Anything else, or nothing to change, comes back as it was.
 */
export function likeIn<T>(data: T, id: string, favorite: boolean): T {
  if (Array.isArray(data)) return (likeCards(data as Liked[], id, favorite) as T | null) ?? data;
  if (!data || typeof data !== "object") return data;
  const o = data as Record<string, unknown>;
  if (Array.isArray(o.episodes)) {
    const episodes = likeCards(o.episodes as Liked[], id, favorite);
    return episodes ? ({ ...o, episodes } as T) : data;
  }
  const ep = o.episode as Liked | undefined;
  if (ep && typeof ep === "object" && ep.id === id && ep.favorite !== favorite) return { ...o, episode: { ...ep, favorite } } as T;
  return data;
}
