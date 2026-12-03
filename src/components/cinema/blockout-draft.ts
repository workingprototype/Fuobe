import { normalizeScene, REF_ROLES, type RefRole } from "@/lib/blockout";
import { BLOCKOUT_MODELS } from "@/lib/catalog/cinema";
import type { BlockoutBeat, BlockoutDraft, BlockoutRefItem, BlockoutSource } from "./blockout-panel";

/** How many of Blockout to film's Advanced settings differ from their defaults: words in a field, Quality, Sound off. */
export function blockoutAdvancedChanged(d: Pick<BlockoutDraft, "style" | "sounds" | "avoid" | "constraints" | "resolution" | "audio">, o: { resolution?: string; defaultResolution?: string; sound: boolean }): number {
  const words = [d.style, d.sounds, d.avoid, d.constraints].filter((w) => w.trim()).length;
  const quality = !!d.resolution && !!o.resolution && o.resolution.toLowerCase() !== (o.defaultResolution ?? "").toLowerCase();
  return words + (quality ? 1 : 0) + (o.sound && !d.audio ? 1 : 0);
}

/**
 * The blockout draft as this browser keeps it with the prompt draft: what has landed (a reference still uploading is
 * left out), or null when there is nothing to keep. Another model, a picked Quality or Sound off is kept on its own too.
 */
export function keptBlockout(d: BlockoutDraft): BlockoutDraft | null {
  const refs = d.refs.filter((r) => r.url && !r.uploading).map((r) => ({ id: r.id, url: r.url, role: r.role, ...(r.name ? { name: r.name } : {}) }));
  const empty = !d.source && !d.scene && !d.beats.length && !refs.length && ![d.style, d.sounds, d.avoid, d.constraints].some((w) => w.trim()) && d.prompt === null;
  const picked = d.modelId !== BLOCKOUT_MODELS.cloud[0] || d.resolution !== undefined || !d.audio;
  return empty && !picked ? null : { ...d, refs };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** A file this app serves (an upload or a render), never a page's own blob: address. */
const fileUrl = (v: unknown) => (typeof v === "string" && /^\/api\/files\//.test(v) ? v.slice(0, 500) : undefined);
const ROLES = new Set<string>(REF_ROLES.map((r) => r.id));

function readSource(v: unknown): BlockoutSource | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const video = fileUrl(s.video);
  const seconds = num(s.seconds);
  const from = s.from === "upload" || s.from === "build" || s.from === "scene" ? s.from : undefined;
  if (!video || seconds === undefined || seconds <= 0 || !from) return null;
  const depth = fileUrl(s.depth);
  const firstFrame = fileUrl(s.firstFrame);
  return {
    video,
    seconds,
    from,
    ...(depth ? { depth } : {}),
    ...(depth && s.depthInvert === true ? { depthInvert: true } : {}),
    ...(firstFrame ? { firstFrame } : {}),
    ...(s.unmeasured === true ? { unmeasured: true } : {}),
    ...(s.webm === true ? { webm: true } : {}),
    ...(typeof s.aspect === "string" && /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(s.aspect) ? { aspect: s.aspect } : {}),
    ...(typeof s.name === "string" && s.name ? { name: s.name.slice(0, 200) } : {}),
  };
}

function readBeats(v: unknown): BlockoutBeat[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .map((b, i) => ({ id: text(b.id, 40) || `b${i}`, start: Math.max(0, num(b.start) ?? 0), label: text(b.label, 80) ?? "", words: text(b.words, 600) ?? "" }))
    .slice(0, 24);
}

function readRefs(v: unknown): BlockoutRefItem[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .flatMap((r, i) => {
      const url = fileUrl(r.url);
      if (!url) return [];
      const name = text(r.name, 60);
      return [{ id: text(r.id, 40) || `r${i}`, url, role: (ROLES.has(String(r.role)) ? r.role : "location") as RefRole, ...(name ? { name } : {}) }];
    })
    .slice(0, 8);
}

/** A kept blockout draft read back over `base` (a fresh draft): anything missing or not as it should be stays as in `base`. */
export function readBlockout(saved: unknown, base: BlockoutDraft, models: readonly string[]): BlockoutDraft {
  if (!saved || typeof saved !== "object") return base;
  const s = saved as Record<string, unknown>;
  const modelId = typeof s.modelId === "string" && models.includes(s.modelId) ? s.modelId : base.modelId;
  return {
    source: readSource(s.source),
    scene: s.scene && typeof s.scene === "object" ? normalizeScene(s.scene) : null,
    beats: readBeats(s.beats),
    refs: readRefs(s.refs),
    style: text(s.style, 600) ?? base.style,
    sounds: text(s.sounds, 600) ?? base.sounds,
    avoid: text(s.avoid, 600) ?? base.avoid,
    constraints: text(s.constraints, 600) ?? base.constraints,
    modelId,
    ...(modelId === s.modelId && typeof s.resolution === "string" ? { resolution: s.resolution.slice(0, 20) } : {}),
    audio: typeof s.audio === "boolean" ? s.audio : base.audio,
    prompt: typeof s.prompt === "string" ? s.prompt.slice(0, 60_000) : null,
  };
}
