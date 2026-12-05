import { keptText } from "@/lib/kept-draft";
import { GENRES, MAX_IDEA, MAX_SCRIPT, MAX_TOPIC, type FacelessGenre } from "@/lib/catalog/faceless";

/** What Faceless Studio's start keeps in this tab (lib/kept-draft.ts): the genre, the channel idea and the reference link. */
export interface FacelessStartDraft {
  genre: FacelessGenre;
  idea: string;
  reference: string;
}

export const FACELESS_START_KEY = "fuobe:kept:faceless-start";
export const FACELESS_START_GENRE: FacelessGenre = "education";
const MAX_REFERENCE = 500;

export const facelessStartEmpty = (d: FacelessStartDraft) => !d.idea.trim() && !d.reference.trim() && d.genre === FACELESS_START_GENRE;

/** A stored start read back with every field checked; null for junk or one that holds nothing. */
export function parseFacelessStart(v: unknown): FacelessStartDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const d: FacelessStartDraft = {
    genre: GENRES.some((g) => g.id === o.genre) ? (o.genre as FacelessGenre) : FACELESS_START_GENRE,
    idea: keptText(o.idea, MAX_IDEA),
    reference: keptText(o.reference, MAX_REFERENCE),
  };
  return facelessStartEmpty(d) ? null : d;
}

/** A new episode's own topic and pasted script, kept per channel. */
export interface FacelessEpisodeDraft {
  own: string;
  scriptMode: "ai" | "pasted";
  script: string;
}

export const facelessEpisodeKey = (channelId: string) => `fuobe:kept:faceless-episode:${channelId}`;

export const facelessEpisodeEmpty = (d: FacelessEpisodeDraft) => !d.own.trim() && !d.script.trim();

export function parseFacelessEpisode(v: unknown): FacelessEpisodeDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const d: FacelessEpisodeDraft = {
    own: keptText(o.own, MAX_TOPIC),
    scriptMode: o.scriptMode === "pasted" ? "pasted" : "ai",
    script: keptText(o.script, MAX_SCRIPT),
  };
  return facelessEpisodeEmpty(d) ? null : d;
}

/** The mark on the browser history entry of the wizard's second step, so Back returns to the first. */
export const EPISODE_STEP_MARK = "fuobeEpisodeStep";

const asRecord = (state: unknown): Record<string, unknown> => (state && typeof state === "object" && !Array.isArray(state) ? { ...(state as Record<string, unknown>) } : {});

export const onSecondStep = (state: unknown): boolean => asRecord(state)[EPISODE_STEP_MARK] === 2;

/** The history entry's state with the second-step mark, keeping everything else the router keeps there. */
export const markSecondStep = (state: unknown): Record<string, unknown> => ({ ...asRecord(state), [EPISODE_STEP_MARK]: 2 });

export function unmarkStep(state: unknown): Record<string, unknown> {
  const rest = asRecord(state);
  delete rest[EPISODE_STEP_MARK];
  return rest;
}

/** The step a Back or Forward lands on: the second only on its own entry, and only while it can be shown. */
export const stepFromHistory = (state: unknown, ready: boolean): 1 | 2 => (onSecondStep(state) && ready ? 2 : 1);
