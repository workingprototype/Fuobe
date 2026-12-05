import { keptText } from "@/lib/kept-draft";
import { CF_LENGTH_VALUES, MAX_EPISODES, MAX_PROMPT } from "@/lib/catalog/content-factory";

/** What Content Factory's composer keeps in this tab (lib/kept-draft.ts): what the series is about, its length and episodes. */
export interface ContentFactoryDraft {
  prompt: string;
  length: number;
  episodes: number;
}

export const CONTENT_FACTORY_DRAFT_KEY = "fuobe:kept:content-factory";
export const CF_START = { length: 30, episodes: 1 } as const;

export const contentFactoryDraftEmpty = (d: ContentFactoryDraft) => !d.prompt.trim() && d.length === CF_START.length && d.episodes === CF_START.episodes;

/** A stored composer read back with every field checked (a length or count it doesn't offer falls back); null for junk or nothing kept. */
export function parseContentFactoryDraft(v: unknown): ContentFactoryDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const n = typeof o.episodes === "number" && Number.isInteger(o.episodes) ? o.episodes : CF_START.episodes;
  const d: ContentFactoryDraft = {
    prompt: keptText(o.prompt, MAX_PROMPT),
    length: typeof o.length === "number" && CF_LENGTH_VALUES.includes(o.length) ? o.length : CF_START.length,
    episodes: Math.max(1, Math.min(MAX_EPISODES, n)),
  };
  return contentFactoryDraftEmpty(d) ? null : d;
}
