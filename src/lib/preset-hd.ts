/**
 * The larger copies of a preset cover (preset-hd.generated.ts, made by scripts/gen-preset-hd.mjs): a cover's still or
 * clip URL as the cards hold it (/previews/presets/<id>.jpg, /previews/presets/peak/<id>.jpg, /previews/presets/<id>.mp4,
 * or the frame its examples rest on, /examples/<id>/<n>/out-peak.jpg) and the copies a box can choose from by its size
 * and the screen's pixel ratio. A cover without copies has none, and its card keeps its published files.
 *
 * A cover added to Home's rows later (src/lib/home-cover-variants.ts, its files in /previews/presets/variants/) has its
 * copies by a fixed rule rather than in the generated list: hd/<w>/<name>.avif and .jpg for its still, hd/<w>/<name>.mp4
 * for its clip, at each of VARIANT_WIDTHS, and hd/320/<name>.avif, each with the version of the file it copies (which is
 * made over all of them). They are made as a preset's own are (scripts/eval/lib/hd-copies.mjs).
 */
import type { Sized } from "@/lib/media-pick";
import { PRESET_HD } from "@/lib/preset-hd.generated";

/** The published clips' width (scripts/eval/lib/covers.mjs CLIP_PX), and the small stills' (thumbOf). */
export const PUBLISHED_PX = 512;
export const SMALL_PX = 320;

const STILL = /^\/previews\/presets\/(peak\/)?([a-z0-9-]+)\.jpg(?:\?|$)/;
const CLIP = /^\/previews\/presets\/([a-z0-9-]+)\.mp4(?:\?|$)/;

/** The widths every cover added to Home later has its still and clip at (scripts/eval/lib/hd-copies.mjs CLIP_WIDTHS). */
export const VARIANT_WIDTHS = [640, 1024];
const VARIANT = /^\/previews\/presets\/variants\/([a-z0-9-]+)\.(jpg|mp4)(\?v=[0-9a-f]{8})?$/;
/** A cover added later's copy of the file at `url` (its still or its clip), at width `w`, as `ext`. */
const variantCopy = (url: string, w: number, ext: string) => {
  const m = VARIANT.exec(url)!;
  return `/previews/presets/variants/hd/${w}/${m[1]}.${ext}${m[3] ?? ""}`;
};

/**
 * The copies of a cover added later's still (AVIF and JPEG at each width, then its 320 px AVIF) or clip (at each
 * width), bare and in this order: the order its version is made over, after the file itself (and a still's thumb).
 */
export function variantHdFiles(url: string): string[] {
  const m = VARIANT.exec(url);
  if (!m) return [];
  const bare = (u: string) => u.split("?")[0];
  if (m[2] === "mp4") return VARIANT_WIDTHS.map((w) => bare(variantCopy(url, w, "mp4")));
  return [...VARIANT_WIDTHS.flatMap((w) => [variantCopy(url, w, "avif"), variantCopy(url, w, "jpg")]), variantCopy(url, SMALL_PX, "avif")].map(bare);
}

/** The preset whose examples rest on a frame (its published URL, bare), for the covers that have a copy of it. */
const REST_OF = new Map(Object.entries(PRESET_HD).flatMap(([id, e]) => (e.rest ? [[e.rest, id] as const] : [])));

/** A still's choices for a `<picture>`: its AVIF copies, and its JPEG ones (the published files first). */
export interface StillSources {
  avif: string;
  jpeg: string;
}

/** Which cover a still URL is, and which of its stills: its poster, its peak frame or its examples' resting frame. */
function stillOf(still: string): { id: string; kind: "poster" | "peak" | "rest" } | undefined {
  const m = STILL.exec(still);
  if (m) return PRESET_HD[m[2]] ? { id: m[2], kind: m[1] ? "peak" : "poster" } : undefined;
  const id = REST_OF.get(still.split("?")[0]);
  return id ? { id, kind: "rest" } : undefined;
}

const isVariantStill = (still: string) => VARIANT.exec(still)?.[2] === "jpg";

/** Whether a still has larger copies (presetStillSources gives them). */
export const hasHdStill = (still: string) => !!stillOf(still) || isVariantStill(still);

/**
 * A cover added later's still in each of its copies, by width: AVIF at 320 px and each of VARIANT_WIDTHS; JPEG as its
 * 320 px `thumb` (thumbOf) when given, itself at PUBLISHED_PX and each of VARIANT_WIDTHS. Undefined for any other still.
 */
export function variantStillCopies(still: string, thumb?: string): { avif: Sized[]; jpeg: Sized[] } | undefined {
  if (!isVariantStill(still)) return undefined;
  return {
    avif: [SMALL_PX, ...VARIANT_WIDTHS].map((w) => ({ src: variantCopy(still, w, "avif"), w })),
    jpeg: [...(thumb ? [{ src: thumb, w: SMALL_PX }] : []), { src: still, w: PUBLISHED_PX }, ...VARIANT_WIDTHS.map((w) => ({ src: variantCopy(still, w, "jpg"), w }))],
  };
}

const srcSet = (copies: Sized[]) => copies.map((c) => `${c.src} ${c.w}w`).join(", ");

/** The srcsets of a cover's still with larger copies, or undefined. `thumb` is its 320 px JPEG (thumbOf), when it has one. */
export function presetStillSources(still: string, thumb?: string): StillSources | undefined {
  const variant = variantStillCopies(still, thumb);
  if (variant) return { avif: srcSet(variant.avif), jpeg: srcSet(variant.jpeg) };
  const of = stillOf(still);
  if (!of) return undefined;
  const hd = PRESET_HD[of.id];
  const dir = of.kind === "poster" ? "" : `${of.kind}/`;
  const at = (w: number, ext: string) => `/previews/presets/hd/${w}/${dir}${of.id}.${ext}?v=${hd.v}`;
  // The examples' resting frame has no 320 px JPEG beside it; a still cover is published wider than a clip's.
  const small = of.kind !== "rest" && thumb ? [`${thumb} ${SMALL_PX}w`] : [];
  return {
    avif: [SMALL_PX, ...hd.w].map((w) => `${at(w, "avif")} ${w}w`).join(", "),
    jpeg: [...small, `${still} ${hd.still ?? PUBLISHED_PX}w`, ...hd.w.map((w) => `${at(w, "jpg")} ${w}w`)].join(", "),
  };
}

/** A cover clip's copies by width (its own 512 px file first), or just itself when it has none. */
export function presetClipCopies(video: string): Sized[] {
  if (VARIANT.exec(video)?.[2] === "mp4") return [{ src: video, w: PUBLISHED_PX }, ...VARIANT_WIDTHS.map((w) => ({ src: variantCopy(video, w, "mp4"), w }))];
  const m = CLIP.exec(video);
  const hd = m && PRESET_HD[m[1]];
  if (!m || !hd || hd.still) return [{ src: video, w: PUBLISHED_PX }];
  return [{ src: video, w: PUBLISHED_PX }, ...hd.w.map((w) => ({ src: `/previews/presets/hd/${w}/${m[1]}.mp4?v=${hd.v}`, w }))];
}

/** Every copy a cover has (bare URLs): its clip and stills at each width, its peak's and resting frame's when it has them, and its 320 px AVIFs. */
export function presetHdFiles(id: string, hasPeak: boolean): string[] {
  const hd = PRESET_HD[id];
  if (!hd) return [];
  const kinds = ["", ...(hd.still ? [] : [...(hasPeak ? ["peak/"] : []), ...(hd.rest ? ["rest/"] : [])])];
  const at = (w: number, ext: string, dir = "") => `/previews/presets/hd/${w}/${dir}${id}.${ext}`;
  return [
    ...hd.w.flatMap((w) => [...(hd.still ? [] : [at(w, "mp4")]), ...kinds.flatMap((k) => [at(w, "avif", k), at(w, "jpg", k)])]),
    ...kinds.map((k) => at(SMALL_PX, "avif", k)),
  ];
}
