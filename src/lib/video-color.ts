/**
 * The colours browser-made videos are stored in. Encoders turn RGB into YUV in different ways (Chrome's hardware H.264
 * encoder writes full-range samples and says nothing about them), so frames are converted here and handed over as
 * limited-range I420, the range players assume when a file says nothing. H.264 uses the BT.709 matrix and the file
 * names it; VP8 and VP9 use BT.601, which their decoders assume (ffmpeg ignores WebM colour tags for them). Pure.
 */

/** A colour space in WebCodecs' names (VideoColorSpaceInit). */
export interface ColorSpaceNames {
  primaries?: string | null;
  transfer?: string | null;
  matrix?: string | null;
  fullRange?: boolean | null;
}

/** The same colour space as the numbers ISO/IEC 23091-2 gives them (what MP4's colr box and WebM's Colour hold). */
export interface ColorCodes {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export type YuvMatrix = "bt709" | "smpte170m";

/** Canvas pixels: sRGB primaries and transfer (BT.709 primaries are sRGB's). */
const SRGB = { primaries: "bt709", transfer: "iec61966-2-1" } as const;

/** H.264 frames: limited-range BT.709. */
export const AVC_COLOR = { ...SRGB, matrix: "bt709", fullRange: false } as const satisfies ColorSpaceNames;
/** VP8 and VP9 frames: limited-range BT.601. */
export const VPX_COLOR = { ...SRGB, matrix: "smpte170m", fullRange: false } as const satisfies ColorSpaceNames;

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, "iec61966-2-1": 13, pq: 16, hlg: 18 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 };

/** The codes for a colour space, or null when any part of it is missing or unknown. */
export function colorCodes(cs: ColorSpaceNames | null | undefined): ColorCodes | null {
  const p = PRIMARIES[cs?.primaries ?? ""];
  const t = TRANSFER[cs?.transfer ?? ""];
  const m = MATRIX[cs?.matrix ?? ""];
  if (p === undefined || t === undefined || m === undefined || typeof cs?.fullRange !== "boolean") return null;
  return { primaries: p, transfer: t, matrix: m, fullRange: cs.fullRange };
}

/** Kr and Kb of each matrix (Kg = 1 − Kr − Kb). */
const K: Record<YuvMatrix, [number, number]> = { bt709: [0.2126, 0.0722], smpte170m: [0.299, 0.114] };

/** Bytes of an I420 frame: a full Y plane, then U and V at half width and height (rounded up). */
export const i420Size = (width: number, height: number) => width * height + 2 * ((width + 1) >> 1) * ((height + 1) >> 1);

/**
 * RGBA pixels (alpha ignored) as limited-range I420: Y = 16 + 219 × luma / 255, U and V = 128 ± 224 / 255 of the
 * colour difference, each chroma sample from the mean of its 2 × 2 pixels. `out` is reused when it is big enough.
 */
export function rgbaToI420(rgba: ArrayLike<number>, width: number, height: number, matrix: YuvMatrix, out?: Uint8Array): Uint8Array {
  const size = i420Size(width, height);
  const dst = out && out.length >= size ? out : new Uint8Array(size);
  const [kr, kb] = K[matrix];
  const kg = 1 - kr - kb;
  const ys = 219 / 255;
  const yr = ys * kr, yg = ys * kg, yb = ys * kb;
  // U = (B − Y) / (2 (1 − Kb)), V = (R − Y) / (2 (1 − Kr)), scaled by 224 / 255; a block's four pixels are summed, so / 4.
  const u = 224 / 255 / (2 * (1 - kb)) / 4;
  const v = 224 / 255 / (2 * (1 - kr)) / 4;
  const ur = -kr * u, ug = -kg * u, ub = (1 - kb) * u;
  const vr = (1 - kr) * v, vg = -kg * v, vb = -kb * v;
  const cw = (width + 1) >> 1;
  const ch = (height + 1) >> 1;
  const uAt = width * height;
  const vAt = uAt + cw * ch;
  for (let by = 0; by < ch; by++) {
    const row0 = 2 * by * width;
    const row1 = Math.min(2 * by + 1, height - 1) * width;
    for (let bx = 0; bx < cw; bx++) {
      const x0 = 2 * bx;
      const x1 = Math.min(x0 + 1, width - 1);
      // The block's four pixels (an odd last row or column repeats its neighbour), written out for speed.
      let p = row0 + x0;
      let o = 4 * p;
      let R = rgba[o], G = rgba[o + 1], B = rgba[o + 2];
      dst[p] = (16.5 + yr * R + yg * G + yb * B) | 0;
      let r = R, g = G, b = B;
      p = row0 + x1;
      o = 4 * p;
      R = rgba[o];
      G = rgba[o + 1];
      B = rgba[o + 2];
      dst[p] = (16.5 + yr * R + yg * G + yb * B) | 0;
      r += R;
      g += G;
      b += B;
      p = row1 + x0;
      o = 4 * p;
      R = rgba[o];
      G = rgba[o + 1];
      B = rgba[o + 2];
      dst[p] = (16.5 + yr * R + yg * G + yb * B) | 0;
      r += R;
      g += G;
      b += B;
      p = row1 + x1;
      o = 4 * p;
      R = rgba[o];
      G = rgba[o + 1];
      B = rgba[o + 2];
      dst[p] = (16.5 + yr * R + yg * G + yb * B) | 0;
      r += R;
      g += G;
      b += B;
      const c = by * cw + bx;
      dst[uAt + c] = (128.5 + ur * r + ug * g + ub * b) | 0;
      dst[vAt + c] = (128.5 + vr * r + vg * g + vb * b) | 0;
    }
  }
  return dst;
}
