import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AVC_COLOR, colorCodes, i420Size, rgbaToI420, VPX_COLOR, type YuvMatrix } from "@/lib/video-color";
import { tempDir } from "./helpers/temp-dir";

/** The frames browser-made videos are encoded from: RGBA as limited-range I420, and the colour codes files carry. */

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

/** RGBA pixels of a w × h picture painted by `at(x, y)`. */
function picture(w: number, h: number, at: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = at(x, y);
      px.set([r, g, b, 255], (y * w + x) * 4);
    }
  return px;
}

/** One flat colour's Y, U and V. */
function yuvOf(rgb: [number, number, number], matrix: YuvMatrix): number[] {
  const out = rgbaToI420(picture(2, 2, () => rgb), 2, 2, matrix);
  return [out[0], out[4], out[5]];
}

describe("colorCodes", () => {
  it("gives the ISO/IEC 23091-2 codes of the colour spaces frames are made in", () => {
    expect(colorCodes(AVC_COLOR)).toEqual({ primaries: 1, transfer: 13, matrix: 1, fullRange: false });
    expect(colorCodes(VPX_COLOR)).toEqual({ primaries: 1, transfer: 13, matrix: 6, fullRange: false });
    expect(colorCodes({ primaries: "bt2020", transfer: "pq", matrix: "bt2020-ncl", fullRange: true })).toEqual({ primaries: 9, transfer: 16, matrix: 9, fullRange: true });
  });

  it("gives nothing for a colour space with a part missing or unknown", () => {
    expect(colorCodes(undefined)).toBeNull();
    expect(colorCodes({ primaries: "bt709", transfer: "bt709", matrix: "bt709" })).toBeNull();
    expect(colorCodes({ primaries: null, transfer: "bt709", matrix: "bt709", fullRange: false })).toBeNull();
    expect(colorCodes({ primaries: "bt709", transfer: "gamma28", matrix: "bt709", fullRange: false })).toBeNull();
  });
});

describe("rgbaToI420", () => {
  it("puts greys in 16 to 235 with no colour", () => {
    for (const v of [0, 1, 5, 23, 128, 200, 254, 255]) {
      for (const m of ["bt709", "smpte170m"] as const) expect(yuvOf([v, v, v], m)).toEqual([Math.round(16 + (219 * v) / 255), 128, 128]);
    }
  });

  it("matches the standard values of the primaries", () => {
    // BT.709 and BT.601 limited-range Y, Cb, Cr of red, green, blue and white.
    expect(yuvOf([255, 0, 0], "bt709")).toEqual([63, 102, 240]);
    expect(yuvOf([0, 255, 0], "bt709")).toEqual([173, 42, 26]);
    expect(yuvOf([0, 0, 255], "bt709")).toEqual([32, 240, 118]);
    expect(yuvOf([255, 0, 0], "smpte170m")).toEqual([81, 90, 240]);
    expect(yuvOf([0, 255, 0], "smpte170m")).toEqual([145, 54, 34]);
    expect(yuvOf([0, 0, 255], "smpte170m")).toEqual([41, 240, 110]);
    expect(yuvOf([255, 255, 255], "bt709")).toEqual([235, 128, 128]);
  });

  it("lays out Y, then U, then V, each chroma sample the mean of its 2 × 2 pixels", () => {
    // 4 × 2: a black and white checker on the left block, flat red on the right.
    const px = picture(4, 2, (x, y) => (x < 2 ? ((x + y) % 2 ? [255, 255, 255] : [0, 0, 0]) : [255, 0, 0]));
    const out = rgbaToI420(px, 4, 2, "bt709");
    expect(out).toHaveLength(i420Size(4, 2));
    expect([...out.subarray(0, 8)]).toEqual([16, 235, 63, 63, 235, 16, 63, 63]);
    expect([...out.subarray(8, 10)]).toEqual([128, 102]);
    expect([...out.subarray(10, 12)]).toEqual([128, 240]);
  });

  it("takes odd sizes (the last row and column share their chroma)", () => {
    expect(i420Size(3, 3)).toBe(9 + 2 * 4);
    const out = rgbaToI420(picture(3, 3, () => [0, 0, 255]), 3, 3, "bt709");
    expect([...out]).toEqual([...Array(9).fill(32), ...Array(4).fill(240), ...Array(4).fill(118)]);
  });

  it("writes into the buffer it is given when that is big enough", () => {
    const buf = new Uint8Array(i420Size(2, 2));
    expect(rgbaToI420(picture(2, 2, () => [9, 9, 9]), 2, 2, "bt709", buf)).toBe(buf);
    expect(rgbaToI420(picture(2, 2, () => [9, 9, 9]), 2, 2, "bt709", new Uint8Array(3))).toHaveLength(6);
  });

  it.skipIf(!hasFfmpeg)("decodes back to the same pixels in ffmpeg (limited range, the matrix the file names)", () => {
    const dir = tempDir("fuobe-video-color-");
    try {
      // 16 × 8 blocks of 2 × 2 pixels, each a different colour, so chroma subsampling loses nothing.
      const W = 32, H = 16;
      const colour = (x: number, y: number): [number, number, number] => {
        const k = (x >> 1) + 16 * (y >> 1);
        return [(k * 37) % 256, (k * 91 + 40) % 256, (k * 53 + 200) % 256];
      };
      const px = picture(W, H, colour);
      for (const [matrix, name] of [
        ["bt709", "bt709"],
        ["smpte170m", "smpte170m"],
      ] as const) {
        const raw = path.join(dir, `${name}.yuv`);
        fs.writeFileSync(raw, rgbaToI420(px, W, H, matrix));
        const rgb = execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${W}x${H}`, "-color_range", "tv", "-colorspace", name, "-i", raw, "-vf", `scale=in_color_matrix=${name}:in_range=tv:out_range=pc:flags=neighbor+accurate_rnd+full_chroma_int`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
        let worst = 0;
        for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(rgb[i * 3 + c] - px[i * 4 + c]));
        expect(worst, matrix).toBeLessThanOrEqual(2);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
