import { CHARACTER_SWAP, type CharacterChoice, type CharacterOptions } from "@/lib/catalog/character-swap";
import type { FinishOptions, GenjutsuLook, GenjutsuMode, GenjutsuQuality, GenjutsuTarget, GenjutsuTier, ObjectEdit, PictureOptions, SceneAction } from "@/lib/catalog/genjutsu";
import type { ReshootOptions } from "@/lib/catalog/reshoot";
import type { OriginalSound } from "@/lib/av/original-sound";
import type { DraftValue } from "@/lib/guest-draft";
import type { TrimRange } from "@/lib/trim-range";

/**
 * Genjutsu's form as this tab keeps it (sessionStorage, through a reload and a sign-up): every mode's words and
 * settings, the part of the clip, and the clip and pictures (uploaded ones by address; a guest's kept in this browser,
 * src/lib/held-files.ts). Saved with src/lib/guest-draft.ts under GENJUTSU_DRAFT_PATH, so kept files stay kept.
 */

export const GENJUTSU_DRAFT_PATH = "/genjutsu";

export interface GenjutsuFormState {
  mode: GenjutsuMode;
  targets: Partial<Record<GenjutsuMode, GenjutsuTarget>>;
  subject: string;
  prompts: Partial<Record<GenjutsuMode, string>>;
  picked: Record<string, string>;
  tier: GenjutsuTier;
  quality: GenjutsuQuality;
  lookChoice: "fuobe" | "soul" | "custom";
  look: GenjutsuLook | null;
  /** A custom look's pictures, uploaded. */
  customRefs: string[];
  words: string;
  charQuality: CharacterChoice;
  character: CharacterOptions;
  seed: string;
  seedFor: GenjutsuMode | null;
  longPart: boolean;
  action: SceneAction;
  objectEdit: ObjectEdit;
  picture: Omit<PictureOptions, "stage" | "frame" | "scene">;
  finish: FinishOptions;
  reshoot: ReshootOptions;
  soundAsked: OriginalSound | null;
  range: TrimRange | null;
}

/** The draft as saved: the clip in `slots.clip`, the pictures in `refs`, the rest in `form`. */
export type GenjutsuDraft = {
  slots: { clip?: DraftValue | null };
  refs: DraftValue[];
  form: GenjutsuFormState;
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A saved form read back: only what still reads as this form's (an older or edited copy loses what doesn't). `modes`: the modes there are. */
export function readForm(raw: unknown, modes: readonly string[]): Partial<GenjutsuFormState> {
  if (!isObj(raw)) return {};
  const isMode = (v: unknown): v is GenjutsuMode => typeof v === "string" && modes.includes(v);
  const out: Partial<GenjutsuFormState> = {};
  if (isMode(raw.mode)) out.mode = raw.mode;
  for (const k of ["targets", "prompts", "picked", "character", "objectEdit", "picture", "finish", "reshoot"] as const) if (isObj(raw[k])) (out as Record<string, unknown>)[k] = raw[k];
  for (const k of ["subject", "words", "seed"] as const) if (typeof raw[k] === "string") out[k] = raw[k];
  if (raw.tier === "standard" || raw.tier === "high") out.tier = raw.tier;
  if (typeof raw.quality === "string") out.quality = raw.quality as GenjutsuQuality;
  if (typeof raw.charQuality === "string") out.charQuality = raw.charQuality as CharacterChoice;
  if (raw.lookChoice === "fuobe" || raw.lookChoice === "soul" || raw.lookChoice === "custom") out.lookChoice = raw.lookChoice;
  if (isObj(raw.look) || raw.look === null) out.look = raw.look as GenjutsuLook | null;
  if (Array.isArray(raw.customRefs)) out.customRefs = raw.customRefs.filter((r): r is string => typeof r === "string" && r.startsWith("/api/files/"));
  if (raw.seedFor === null || isMode(raw.seedFor)) out.seedFor = raw.seedFor;
  if (typeof raw.longPart === "boolean") out.longPart = raw.longPart;
  if (raw.action === "change" || raw.action === "remove" || raw.action === "background") out.action = raw.action;
  if (raw.soundAsked === null || typeof raw.soundAsked === "string") out.soundAsked = raw.soundAsked as OriginalSound | null;
  const r = raw.range;
  if (isObj(r) && typeof r.startTime === "number" && typeof r.endTime === "number" && r.endTime > r.startTime) out.range = { startTime: r.startTime, endTime: r.endTime };
  return out;
}

/** A saved clip that can come back: an uploaded one (its address) or one kept in this browser (its kept id). */
export function savedClip(v: unknown): DraftValue | null {
  if (!isObj(v)) return null;
  const held = str(v.held);
  const ref = str(v.ref);
  if (!held && !ref.startsWith("/api/files/")) return null;
  return { ref, preview: held ? "" : ref, kind: "video", ...(str(v.name) && { name: str(v.name) }), ...(held && { held }) };
}

// ---------------------------------------------------------------------------
// Advanced: what is inside, and how much of it differs from its default

/** Character swap's own settings under Advanced that differ from their defaults (`open`: the GPU's own show too). */
export function characterChanged(c: CharacterOptions, open: boolean): number {
  const own = [c.anchor === false, c.anchorModel !== undefined, c.speech !== undefined, !!c.dialogue?.trim(), c.lora !== undefined];
  const gpu = open ? [c.audioGuide === false, c.useMask === false, c.maskGrow !== undefined && c.maskGrow !== CHARACTER_SWAP.maskGrow, c.windowFrames !== undefined, c.historyFrames !== undefined] : [];
  return [...own, ...gpu].filter(Boolean).length;
}

/** Group swap's settings under Advanced that differ from their defaults. */
export function groupChanged(c: CharacterOptions): number {
  return [!!c.hats, c.mouthsFollowSound === false, !!c.edge && c.edge !== "normal", !!c.motionDetail].filter(Boolean).length;
}

/** Scene edit's settings under Advanced that differ from their defaults. */
export function sceneChanged(o: ObjectEdit): number {
  return [!!o.edge && o.edge !== "normal", !!o.motionDetail].filter(Boolean).length;
}

/** From picture's video settings under Advanced that differ from their defaults. */
export function pictureChanged(p: Pick<PictureOptions, "motionDetail" | "renderer">): number {
  return [!!p.motionDetail, !!p.renderer && p.renderer !== "solar"].filter(Boolean).length;
}

/** Fix faces' section length, when it isn't 6.5 s. */
export function finishChanged(f: FinishOptions): number {
  return f.tool === "faces" && f.chunkSeconds !== undefined && f.chunkSeconds !== 6.5 ? 1 : 0;
}

/** Which mode's own settings sit under Advanced (null: none). */
export type AdvancedExtra = "character" | "group" | "scene" | "picture" | "finish" | "reshoot" | null;

export interface AdvancedParts {
  model: boolean;
  /** Standard / High, or Character swap's sizes. */
  quality: boolean;
  resolution: boolean;
  extra: AdvancedExtra;
  seed: boolean;
  sound: boolean;
}

const EXTRA_NAMES: Record<NonNullable<AdvancedExtra>, string[]> = {
  character: ["speech"],
  group: ["edge", "motion detail"],
  scene: ["edge", "motion detail"],
  picture: ["motion detail", "renderer"],
  finish: ["section length"],
  reshoot: [],
};

/** The words after "Advanced ·": what is inside, by name. */
export function advancedContents(p: AdvancedParts): string[] {
  const names = [p.model && "model", p.quality && "quality", p.resolution && "resolution", ...(p.extra ? EXTRA_NAMES[p.extra] : []), p.seed && "seed", p.sound && "sound"].filter((x): x is string => !!x);
  return names.map((n, i) => (i === 0 ? n[0].toUpperCase() + n.slice(1) : n));
}
