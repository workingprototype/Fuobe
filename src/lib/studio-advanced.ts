/** What the content studios keep under Advanced (or "More"): how many of those settings differ from their defaults. Pure. */

const count = (...xs: boolean[]) => xs.filter(Boolean).length;

/**
 * A long list's first `first` items, plus the selected one when it sits further down (so a pick never disappears),
 * and how many stay folded away. `all`: the whole list.
 */
export function firstWithSelected<T extends { id: string }>(list: readonly T[], first: number, selected: string | null | undefined, all = false): { shown: T[]; hidden: number } {
  if (all || list.length <= first) return { shown: [...list], hidden: 0 };
  const shown = list.slice(0, first);
  const pick = selected ? list.findIndex((x) => x.id === selected) : -1;
  if (pick >= first) shown.push(list[pick]);
  return { shown, hidden: list.length - shown.length };
}

/** Shorts: the language (Auto-detect by default) and a model picked over the one that runs by default. */
export function shortsChanged(o: { language: string; picked: string; defaultModel?: string }): number {
  return count(o.language !== "auto", !!o.picked && o.picked !== o.defaultModel);
}

export interface ContentFactoryAdvanced {
  genre: string;
  animation: string;
  episodes: number;
  voice?: unknown;
  review: boolean;
  mode: "here" | "claude";
}

/** Content Factory: genre and animation against what the brief brought (`base`), one episode, no narrator picked, no review, Generate here. */
export function contentFactoryChanged(v: ContentFactoryAdvanced, base: { genre: string; animation: string }): number {
  return count(v.genre !== base.genre, v.animation !== base.animation, v.episodes !== 1, v.voice != null, v.review, v.mode !== "here");
}

/** Faceless Studio's "More ways to start": a reference link or a script of your own. */
export function facelessStartChanged(o: { reference: string; script: unknown }): number {
  return count(!!o.reference.trim(), o.script != null);
}

/**
 * Faceless (and explainer) settings under Advanced: a video model, music model or quality picked over its default.
 * Each is `[picked, default]`; a setting not offered here is left out (undefined).
 */
export function episodeAdvancedChanged(o: { video?: [string | undefined, string | undefined]; music?: [string | undefined, string | undefined]; quality?: [string | undefined, string | undefined] }): number {
  return [o.video, o.music, o.quality].filter((x) => !!x && !!x[0] && x[0] !== x[1]).length;
}

/** Katana: instructions written, a motion model picked over the first one, the reference's soundtrack left out. */
export function katanaChanged(o: { instructions: string; picked?: string; defaultModel?: string; keepAudio: boolean }): number {
  return count(!!o.instructions.trim(), !!o.picked && o.picked !== o.defaultModel, !o.keepAudio);
}
