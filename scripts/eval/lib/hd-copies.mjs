/**
 * How a cover's larger copies are made, in one place: scripts/gen-preset-hd.mjs makes them for a preset's own cover,
 * and a cover added to Home's rows later (src/lib/home-cover-variants.ts) gets the same ones (src/lib/preset-hd.ts). The
 * widths, each width's clip encode, a clip's frame decoded as a browser shows it, and the AVIF and JPEG stills made
 * from that frame. Needs ffmpeg on PATH (or FUOBE_FFMPEG / FUOBE_FFPROBE).
 */
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { CLIP_FPS } from "./covers.mjs";

/** The clip copies' widths (4:3): a 440 px card on a 2x screen takes 1024, a phone's half-width tile 640. */
export const CLIP_WIDTHS = [640, 1024];
/** A still cover's copies (published at 768): a preset's own page shows it 996 px wide on a phone at 3x. */
export const STILL_WIDTHS = [1024];
/** The small AVIF stills' width, as the JPEG thumbs' (thumbOf). */
export const SMALL_PX = 320;
/** The published clips' width: a render no wider has nothing to add. */
export const PUBLISHED_PX = 512;
/** CRF per width: the larger copy is seen larger, so it keeps more. */
export const CRF = { 640: 26, 1024: 25 };
/**
 * The most bits a second a clip copy may take (kbit/s, x264's VBV): a calm clip stays at its CRF, far under it, and a
 * grainy or fast one is held to it, so a 5 s copy weighs at most about 0.75 MB at 640 and 1.3 MB at 1024.
 */
export const MAX_KBPS = { 640: 1200, 1024: 2000 };
export const AVIF_QUALITY = 62;
export const JPEG_QUALITY = 82;
/** The colours every clip is tagged with (libx264 takes them as its own options): its stills are decoded the same way. */
const BT709 = ["-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709", "-color_range", "tv"];

/** Run ffmpeg or ffprobe; its stdout. */
export function tool(name, args, input) {
  const r = spawnSync(process.env[name === "ffmpeg" ? "FUOBE_FFMPEG" : "FUOBE_FFPROBE"] ?? name, args, { input, maxBuffer: 1 << 30 });
  if (r.error?.code === "ENOENT") throw new Error(`the larger copies need ${name} on PATH`);
  if (r.status !== 0) throw new Error(`${name} failed: ${String(r.stderr).trim().split("\n").at(-1)}`);
  return r.stdout;
}

/** A picture's or clip's width. */
export const widthOf = (file) => Number(String(tool("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", file])).trim().split("\n")[0]);

/** Frame `n` of an encoded clip as a PNG, decoded as a browser shows it (BT.709, limited range). */
export const frameOf = (file, n) =>
  tool("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${n}),scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int+lanczos,format=rgb24`, "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "-"]);

/**
 * Encode a looped clip (coverLoop in covers.mjs, decoded at width `w`) at its width's CRF, held to MAX_KBPS, into
 * `out`. Returns the CRF.
 */
export function encodeClip(looped, stream, w, out) {
  const crf = CRF[w] ?? 25;
  const kbps = MAX_KBPS[w] ?? 2000;
  tool("ffmpeg", ["-v", "error", "-y", "-f", "yuv4mpegpipe", "-i", "-", "-an", "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-tune", "film", "-crf", String(crf), "-maxrate", `${kbps}k`, "-bufsize", `${2 * kbps}k`, "-g", String(2 * CLIP_FPS), "-pix_fmt", "yuv420p", ...BT709, "-map_metadata", "-1", "-movflags", "+faststart", out], stream(looped));
  return crf;
}

/** A still's AVIF copy (at `width`, when given), and its JPEG one. */
export const avifOf = (png, width) => (width ? sharp(png).resize(width) : sharp(png)).avif({ quality: AVIF_QUALITY, effort: 6 }).toBuffer();
export const jpegOf = (png) => sharp(png).jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer();

/**
 * Mean difference (of 255) between two pictures' 128x96 grey copies, each taken from its own mean brightness: an older
 * still cut with another colour decode (a few levels lighter or darker all over) still counts as the same frame, and
 * another frame (the subject moved) differs 10 and more.
 */
export async function gap(a, b) {
  const grey = (x) => sharp(x).resize(128, 96, { fit: "fill" }).greyscale().raw().toBuffer();
  const [p, q] = await Promise.all([grey(a), grey(b)]);
  const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  const [mp, mq] = [mean(p), mean(q)];
  let sum = 0;
  for (let i = 0; i < p.length; i++) sum += Math.abs(p[i] - mp - (q[i] - mq));
  return sum / p.length;
}
