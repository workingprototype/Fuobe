/**
 * What a studio's composer keeps between visits, as plain functions (the composer reads and writes the browser's storage):
 * - the last model and its plain settings, per studio and engine (localStorage), checked again before it is used;
 * - the attachments already on the server, per page and studio for this tab (sessionStorage), beside the words kept there;
 * - the prompts run, newest first, per person (localStorage, stored-list.ts);
 * - the last run sent, so the same draft pressed again at once asks first.
 */
import { studioResolutions } from "@/lib/catalog/regenerate";
import type { Engine, GenParams, ModelDef } from "@/lib/catalog/types";
import { keepDraft, mapValues, type DraftLike, type DraftValue } from "@/lib/guest-draft";

// ---------------------------------------------------------------------------
// The last model and settings

export interface Remembered {
  modelId: string;
  params: GenParams;
}

export type StudioMemory = Partial<Record<Engine, Remembered>>;

export const memoryKey = (feature: string) => `fuobe.studioMemory.${feature}`;

type Plain = string | number | boolean;
const plain = (v: unknown): v is Plain => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/** Settings kept: never a seed, the words, the files or what a single run carries (shots, times, points). */
const KEPT = [
  "aspectRatio",
  "resolution",
  "duration",
  "numOutputs",
  "generateAudio",
  "enhancePrompt",
  "draft",
  "targetFps",
  "slowdown",
  "format",
  "colormap",
  "matteOutput",
  "sideBySide",
  "voice",
  "targetLanguage",
  "sourceLanguage",
] as const;

type Options = ModelDef["options"];

/** Whether the model takes this value for this setting (its own lists; a setting it has no list for is not kept). */
function takes(o: Options, key: (typeof KEPT)[number], v: Plain): boolean {
  switch (key) {
    case "aspectRatio":
      return !!o.aspectRatios?.includes(v as string);
    case "resolution":
      return !!studioResolutions(o)?.includes(v as string);
    case "duration":
      return !!o.durations?.includes(v as number);
    case "numOutputs":
      return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 4;
    case "generateAudio":
      return o.audio === true && typeof v === "boolean";
    case "enhancePrompt":
      return typeof v === "boolean";
    case "draft":
      return !!o.draft && typeof v === "boolean";
    case "targetFps":
      return !!o.fpsTargets?.includes(v as number);
    case "slowdown":
      return !!o.slowdowns?.includes(v as number);
    case "format":
      return !!o.formats?.includes(v as never);
    case "colormap":
      return (o.colormaps ?? ["grayscale"]).includes(v as string);
    case "matteOutput":
      return (o.matteOutputs ?? ["cutout"]).includes(v as never);
    case "sideBySide":
      return !!o.sideBySide && typeof v === "boolean";
    case "voice":
      return !!o.voices?.some((x) => x.id === v);
    case "targetLanguage":
      return !!o.languages?.includes(v as string);
    case "sourceLanguage":
      return !!o.sourceLanguages?.includes(v as string);
  }
}

/**
 * The model's own choices (its enum controls and sliders) in params.extra, with values it takes. Without the model (a
 * memory read back): every plain one that isn't a switch, checked against the model when it is used.
 */
function keptExtra(extra: GenParams["extra"], o: Options | undefined): Record<string, Plain> | undefined {
  const out: Record<string, Plain> = {};
  if (!o) {
    for (const [k, v] of Object.entries(extra ?? {})) if (plain(v) && typeof v !== "boolean") out[k] = v;
    return Object.keys(out).length ? out : undefined;
  }
  for (const c of o.controls ?? []) {
    const v = extra?.[c.param];
    if (plain(v) && typeof v !== "boolean" && c.values.includes(v)) out[c.param] = v;
  }
  for (const s of o.sliders ?? []) {
    const v = extra?.[s.param];
    if (typeof v === "number" && Number.isFinite(v) && v >= s.min && v <= s.max) out[s.param] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The settings worth keeping from a draft's params, as the model takes them: no seed, no words, no files. With a model,
 * only values it offers; without one, every plain setting (checked again when read back).
 */
export function rememberable(params: GenParams, model?: Pick<ModelDef, "options">): GenParams {
  const out: Record<string, unknown> = {};
  for (const k of KEPT) {
    const v = params[k];
    if (plain(v) && (!model || takes(model.options, k, v))) out[k] = v;
  }
  const extra = keptExtra(params.extra, model?.options);
  if (extra) out.extra = extra;
  return out as GenParams;
}

/** A stored memory, whatever the storage held (anything unreadable is nothing). */
export function parseMemory(raw: string | null | undefined): StudioMemory {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object") return {};
    const out: StudioMemory = {};
    for (const e of ["cloud", "open"] as const) {
      const r = (v as Record<string, unknown>)[e] as Partial<Remembered> | undefined;
      if (r && typeof r.modelId === "string" && r.modelId) out[e] = { modelId: r.modelId, params: r.params && typeof r.params === "object" ? rememberable(r.params) : {} };
    }
    return out;
  } catch {
    return {};
  }
}

/** The memory with this engine's entry set to the model and settings now in use. */
export function remember(memory: StudioMemory, engine: Engine, model: Pick<ModelDef, "id" | "options">, params: GenParams): StudioMemory {
  return { ...memory, [engine]: { modelId: model.id, params: rememberable(params, model) } };
}

export interface MemoryCheck {
  engine: Engine;
  /** The models the studio's picker lists. */
  models: readonly ModelDef[];
  /** A retired model's replacement (src/lib/catalog/replaced.ts currentModelId). */
  current: (id: string) => string;
  /** Runs on this engine for this viewer now: switched on, a key when it needs one, and where its runs go takes it. */
  usable: (m: ModelDef) => boolean;
  /** The studio's own defaults, and the ones this viewer opens on (a stand-in where no caption is written, hereDefault). */
  studioDefaults: Record<Engine, string>;
  viewerDefaults: Record<Engine, string>;
}

/**
 * The model and settings to open on from the memory, or null for today's default: one the studio still lists and the
 * viewer can run now, with only the settings it still takes. The studio's own default that this viewer opens on
 * something else in its place (a stand-in) stays with that choice.
 */
export function rememberedDraft(memory: StudioMemory, c: MemoryCheck): Remembered | null {
  const saved = memory[c.engine];
  if (!saved?.modelId) return null;
  const id = c.current(saved.modelId);
  const m = c.models.find((x) => x.id === id);
  if (!m || !c.usable(m)) return null;
  if (id === c.studioDefaults[c.engine] && c.viewerDefaults[c.engine] !== id) return null;
  return { modelId: id, params: { ...m.defaults, ...rememberable(saved.params ?? {}, m) } };
}

/** Equal settings, whatever the order of their keys (a key set to undefined counts as absent). */
export function sameParams(a: GenParams | undefined, b: GenParams | undefined): boolean {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([x], [y]) => (x < y ? -1 : 1))
          .map(([k, x]) => [k, norm(x)]),
      );
    return v;
  };
  return JSON.stringify(norm(a ?? {})) === JSON.stringify(norm(b ?? {}));
}

/** The draft is still on one of the defaults it opened with, at that model's own settings: nothing picked yet. */
export function untouchedDefault(d: { modelId: string; params: GenParams }, defaults: readonly string[], defaultsOf: (id: string) => GenParams | undefined): boolean {
  return defaults.includes(d.modelId) && sameParams(d.params, defaultsOf(d.modelId) ?? {});
}

// ---------------------------------------------------------------------------
// Attachments kept across a reload

export const filesKey = (path: string, feature: string) => `fuobe:draft-files:${path}|${feature}`;

/** A file the server already has (an upload, a library pick, a result): it can come back by its address. */
const onServer = (v: DraftValue) => /^(\/api\/files\/|https:\/\/)/.test(v.ref) && !v.held && !v.uploading && !v.preview.startsWith("blob:");

export type KeptFiles<V extends DraftValue = DraftValue> = Required<Pick<DraftLike<V>, "slots" | "refs">> & Pick<DraftLike<V>, "refClips" | "refAudios">;

/** The attachments of a draft that can come back after a reload (on the server already), or null when there are none. */
export function keptFiles<V extends DraftValue>(d: DraftLike<V>): KeptFiles<V> | null {
  const only = mapValues(keepDraft({ slots: d.slots, refs: d.refs, refClips: d.refClips, refAudios: d.refAudios } as DraftLike<V>), (v) => (onServer(v) ? v : null));
  const slots = Object.fromEntries(Object.entries(only.slots).filter(([, v]) => !!v)) as KeptFiles<V>["slots"];
  const out: KeptFiles<V> = { slots, refs: only.refs };
  if (only.refClips?.length) out.refClips = only.refClips;
  if (only.refAudios?.length) out.refAudios = only.refAudios;
  const any = Object.keys(slots).length > 0 || out.refs.length > 0 || !!out.refClips || !!out.refAudios;
  return any ? out : null;
}

/**
 * Saved attachments as they come back into a studio: only its own slots (`slotKeys`), references where it takes them,
 * each still on the server. Null when nothing fits.
 */
export function restoredFiles<V extends DraftValue>(raw: string | null | undefined, slotKeys: readonly string[], multiRef: boolean): KeptFiles<V> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<KeptFiles<V>>;
    const ok = (x: unknown): x is V => !!x && typeof x === "object" && typeof (x as V).ref === "string" && typeof (x as V).preview === "string" && typeof (x as V).kind === "string" && onServer(x as V);
    const list = (xs: unknown) => (Array.isArray(xs) ? xs.filter(ok) : []);
    const slots = Object.fromEntries(Object.entries(v.slots ?? {}).filter(([k, x]) => slotKeys.includes(k) && ok(x))) as KeptFiles<V>["slots"];
    const out: KeptFiles<V> = { slots, refs: multiRef ? list(v.refs) : [] };
    const clips = list(v.refClips);
    const audios = list(v.refAudios);
    if (clips.length) out.refClips = clips;
    if (audios.length) out.refAudios = audios;
    return Object.keys(slots).length || out.refs.length || clips.length || audios.length ? out : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Recent prompts

/** The prompts run, per person (viewer-storage.ts viewerStamp; a guest's stays empty) and studio. */
export const promptHistoryKey = (feature: string, who: string | null) => `fuobe.promptHistory.${who ?? "guest"}.${feature}`;
export const PROMPT_HISTORY_MAX = 20;

/** The prompts with this one first, once each (trimmed), at most `max`. */
export function pushPrompt(list: readonly string[], prompt: string, max = PROMPT_HISTORY_MAX): string[] {
  const p = prompt.trim();
  if (!p) return [...list].slice(0, max);
  return [p, ...list.filter((x) => x !== p)].slice(0, max);
}

/**
 * One step through the prompts with the arrow keys: `at` is the one on show (null: none, the box was empty). Up goes
 * to an older one, Down to a newer one and past the newest back to an empty box. Null: nothing to go to.
 */
export function historyStep(history: readonly string[], at: number | null, dir: "up" | "down"): { at: number | null; text: string } | null {
  if (dir === "up") {
    const next = at === null ? 0 : at + 1;
    return next < history.length ? { at: next, text: history[next] } : null;
  }
  if (at === null) return null;
  return at === 0 ? { at: null, text: "" } : { at: at - 1, text: history[at - 1] };
}

// ---------------------------------------------------------------------------
// The same run pressed again at once

export const AGAIN_WINDOW_MS = 3000;

/** Was this very draft (its print) sent a moment ago? Then a second press asks before it sends it again. */
export function sameRunSoon(last: { print: string; at: number } | null, print: string, now: number, windowMs = AGAIN_WINDOW_MS): boolean {
  return !!last && last.print === print && now - last.at >= 0 && now - last.at < windowMs;
}

// ---------------------------------------------------------------------------
// Order of references

/** The list with the item at `from` moved to `to` (out of range: the list as it was). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}
