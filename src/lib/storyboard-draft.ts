import { MAX_FRAMES, STORYBOARD_ASPECTS } from "@/lib/catalog/storyboard";
import { keptText } from "@/lib/kept-draft";

/** What the Storyboard composer keeps in this browser until the board is made (references are not kept). */
export interface StoryboardDraft {
  mode: "auto" | "manual";
  story: string;
  count: number;
  scenes: string[];
  style: string;
  aspect: string;
}

export const STORYBOARD_DRAFT_KEY = "fuobe:storyboard-draft";
const STORY_MAX = 4000;
const SCENE_MAX = 1000;
const STYLE_MAX = 400;

/** Nothing typed: no story, no scene and no look. */
export const storyboardDraftEmpty = (d: StoryboardDraft) => !d.story.trim() && !d.scenes.some((s) => s.trim()) && !d.style.trim();

/** A stored draft read back, with every value checked and capped; null when it isn't one or holds nothing typed. */
export function parseStoryboardDraft(v: unknown): StoryboardDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const scenes = (Array.isArray(o.scenes) ? o.scenes : []).slice(0, MAX_FRAMES).map((s) => keptText(s, SCENE_MAX));
  const count = typeof o.count === "number" && Number.isFinite(o.count) ? Math.min(MAX_FRAMES, Math.max(2, Math.round(o.count))) : 4;
  const aspect = typeof o.aspect === "string" && (STORYBOARD_ASPECTS as readonly string[]).includes(o.aspect) ? o.aspect : "16:9";
  const d: StoryboardDraft = {
    mode: o.mode === "manual" ? "manual" : "auto",
    story: keptText(o.story, STORY_MAX),
    count,
    scenes: scenes.length ? scenes : ["", "", ""],
    style: keptText(o.style, STYLE_MAX),
    aspect,
  };
  return storyboardDraftEmpty(d) ? null : d;
}

/** The frames without the one at `i` (the last frame stays: a board has at least one). */
export const removeAt = (xs: string[], i: number): string[] => (xs.length > 1 && i >= 0 && i < xs.length ? xs.filter((_, j) => j !== i) : xs);

/**
 * A removed frame put back at `i` (or at the end when the list got shorter). A full list first gives up an empty frame
 * from the end; null when every frame holds words.
 */
export function insertAt(xs: string[], i: number, text: string, max = MAX_FRAMES): string[] | null {
  let list = xs;
  if (list.length >= max) {
    const empty = list.findLastIndex((s) => !s.trim());
    if (empty < 0) return null;
    list = list.filter((_, j) => j !== empty);
  }
  const at = Math.max(0, Math.min(i, list.length));
  return [...list.slice(0, at), text, ...list.slice(at)];
}
