/** Frame tools for a clip in the viewer: step a frame, playback speed, and a frame as a PNG. */

/** The playback speeds offered, slowest first. */
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** The frame rate assumed when the run doesn't say one. */
export const DEFAULT_FPS = 24;

/** The run's frame rate (params.fps), else DEFAULT_FPS. */
export function frameRate(params: { fps?: unknown } | undefined): number {
  const fps = Number(params?.fps);
  return Number.isFinite(fps) && fps >= 1 && fps <= 240 ? fps : DEFAULT_FPS;
}

/** The time one frame before (-1) or after (+1) `t`, kept inside the clip. */
export function stepTime(t: number, dir: 1 | -1, fps: number, duration: number): number {
  const next = (Number.isFinite(t) ? t : 0) + dir / (fps > 0 ? fps : DEFAULT_FPS);
  const end = Number.isFinite(duration) && duration > 0 ? lastFrameAt(duration) : Infinity;
  return Math.min(end, Math.max(0, next));
}

/** Where the last frame is read: just before the end (a seek to the very end can show nothing). */
export function lastFrameAt(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - 0.05) : 0;
}

/** The next speed up (+1) or down (-1) from `current`, staying at the ends. */
export function nextSpeed(current: number, dir: 1 | -1): number {
  const i = SPEEDS.findIndex((s) => Math.abs(s - current) < 0.001);
  if (i < 0) return dir > 0 ? (SPEEDS.find((s) => s > current) ?? SPEEDS[SPEEDS.length - 1]) : ([...SPEEDS].reverse().find((s) => s < current) ?? SPEEDS[0]);
  return SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, i + dir))];
}

/** "0.25×", "1×", "1.5×". */
export const speedLabel = (s: number) => `${s}×`;

/** "clip.mp4" at 3.25 s → "clip-frame-3.25s.png". */
export function frameFileName(name: string, t: number): string {
  const base = name.replace(/\.[^./]+$/, "") || "frame";
  const at = (Math.round((Number.isFinite(t) ? Math.max(0, t) : 0) * 100) / 100).toString();
  return `${base}-frame-${at}s.png`;
}

// ---------------------------------------------------------------------------
// In the browser

/** The frame a <video> shows now, as a PNG at the clip's own size. Throws when the clip's pixels can't be read. */
export function drawFrame(v: HTMLVideoElement): Promise<Blob> {
  const w = v.videoWidth;
  const h = v.videoHeight;
  if (!w || !h) return Promise.reject(new Error("The clip hasn't loaded yet"));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return Promise.reject(new Error("This browser can't draw the frame"));
  ctx.drawImage(v, 0, 0, w, h);
  return new Promise((resolve, reject) => {
    try {
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("This browser can't draw the frame"))), "image/png");
    } catch (e) {
      reject(e);
    }
  });
}

/** A frame of the clip at `url`, read from a detached <video>: at `at` seconds, or its last frame. */
export async function grabFrameAt(url: string, at: number | "last"): Promise<Blob> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  const wait = (name: "loadeddata" | "seeked") =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("The clip took too long to load")), 15000);
      v.addEventListener(name, () => (clearTimeout(t), resolve()), { once: true });
      v.addEventListener("error", () => (clearTimeout(t), reject(new Error("This clip can't be read in the browser"))), { once: true });
    });
  try {
    const loaded = wait("loadeddata");
    v.src = url;
    await loaded;
    const time = at === "last" ? lastFrameAt(v.duration) : Math.max(0, at);
    if (Math.abs(v.currentTime - time) > 0.01) {
      const seeked = wait("seeked");
      v.currentTime = time;
      await seeked;
    }
    return await drawFrame(v);
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}
