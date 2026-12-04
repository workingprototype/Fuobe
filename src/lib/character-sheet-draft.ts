import { keptText } from "@/lib/kept-draft";
import type { CastAnswers, CastFieldData } from "@/lib/catalog/packs";

export type CharacterSheetMode = "reference" | "cast" | "describe";

/** What Character Sheet keeps in this browser: the tab, the details, the Soul Cast answers and the description (no photos). */
export interface CharacterSheetDraft {
  mode: CharacterSheetMode;
  details: string;
  cast: CastAnswers;
  brief: string;
}

export const CHARACTER_SHEET_DRAFT_KEY = "fuobe:character-sheet-draft";
const MODES: readonly CharacterSheetMode[] = ["reference", "cast", "describe"];
const DETAILS_MAX = 300;
const BRIEF_MAX = 4000;

/** The same answers, whatever their order (an answer left out is the same as none). */
export function sameCast(a: CastAnswers, b: CastAnswers): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));
}

/** Only answers the form offers: a listed option (a few of them for a pick-many field) and the typed "describe" lines. */
export function cleanCast(raw: unknown, fields: CastFieldData[], defaults: CastAnswers): CastAnswers {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: CastAnswers = { ...defaults };
  for (const f of fields) {
    const v = r[f.key];
    if (f.kind === "multi") {
      const opts = f.options.map(String);
      if (Array.isArray(v)) out[f.key] = [...new Set(v.filter((x): x is string => typeof x === "string" && opts.includes(x)))];
    } else if (f.options.some((o) => o === v)) out[f.key] = v as string | number;
    if (f.manual) {
      const text = keptText(r[`${f.key}_text`], DETAILS_MAX);
      if (text) out[`${f.key}_text`] = text;
    }
  }
  return out;
}

/** Nothing typed or chosen beyond the form's start. */
export const characterSheetDraftEmpty = (d: CharacterSheetDraft, defaults: CastAnswers) => !d.details.trim() && !d.brief.trim() && sameCast(d.cast, defaults);

/** A stored draft read back with every answer checked; null for junk or a draft that holds nothing. */
export function parseCharacterSheetDraft(v: unknown, fields: CastFieldData[], defaults: CastAnswers): CharacterSheetDraft | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const d: CharacterSheetDraft = {
    mode: MODES.includes(o.mode as CharacterSheetMode) ? (o.mode as CharacterSheetMode) : "reference",
    details: keptText(o.details, DETAILS_MAX),
    cast: cleanCast(o.cast, fields, defaults),
    brief: keptText(o.brief, BRIEF_MAX),
  };
  return characterSheetDraftEmpty(d, defaults) ? null : d;
}
