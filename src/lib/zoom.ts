/**
 * Zoom and pan for a picture centred in a box (the viewer): `transform: translate(x, y) scale(scale)` with the origin at
 * the picture's centre. Scale 1 is the picture fitted to the box; x and y are pixels from the box's centre.
 */
export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export const FIT: Zoom = { scale: 1, x: 0, y: 0 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** How far in a picture can go: twice its own pixels, and never less than 4×. */
export function maxScale(actual: number): number {
  return Math.max(4, Number.isFinite(actual) ? actual * 2 : 4);
}

/** The scale that shows the picture at its own pixels (100%): its natural width over the fitted width. */
export function actualScale(natural: Size, fitted: Size): number {
  if (!(natural.width > 0) || !(fitted.width > 0)) return 1;
  return natural.width / fitted.width;
}

/** Keeps the scale between fit and `max`, and the picture over the box: no pan past an edge, none on a side that fits. */
export function clampZoom(z: Zoom, fitted: Size, box: Size, max: number): Zoom {
  const scale = clamp(z.scale, 1, max);
  if (scale <= 1.001) return FIT;
  const mx = Math.max(0, (fitted.width * scale - box.width) / 2);
  const my = Math.max(0, (fitted.height * scale - box.height) / 2);
  return { scale, x: clamp(z.x, -mx, mx), y: clamp(z.y, -my, my) };
}

/** Zooms to `scale` keeping the point `p` (pixels from the box's centre) over the same spot of the picture. */
export function zoomAt(z: Zoom, scale: number, p: { x: number; y: number }, fitted: Size, box: Size, max: number): Zoom {
  const s = clamp(scale, 1, max);
  const k = s / z.scale;
  return clampZoom({ scale: s, x: p.x - (p.x - z.x) * k, y: p.y - (p.y - z.y) * k }, fitted, box, max);
}

/** Double-click or Z: back to fit when zoomed in, else to 100% (2× for a picture already shown at its own size) at `p`. */
export function toggleZoom(z: Zoom, actual: number, p: { x: number; y: number }, fitted: Size, box: Size): Zoom {
  if (z.scale > 1.001) return FIT;
  const target = actual > 1.05 ? actual : 2;
  return zoomAt(z, target, p, fitted, box, maxScale(actual));
}

/** The scale factor of one wheel turn: a trackpad pinch (ctrlKey) moves faster per pixel; line steps are bigger. */
export function wheelFactor(deltaY: number, deltaMode = 0, pinch = false): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-clamp(px, -200, 200) * (pinch ? 0.01 : 0.0015));
}

/** The distance between two touch points, for a pinch. */
export function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The size a picture of `natural` size is drawn at to fit `box` without growing past its own pixels. */
export function fitBox(natural: Size, box: Size): Size {
  if (!(natural.width > 0) || !(natural.height > 0) || !(box.width > 0) || !(box.height > 0)) return { width: 0, height: 0 };
  const k = Math.min(1, box.width / natural.width, box.height / natural.height);
  return { width: natural.width * k, height: natural.height * k };
}

/** How far one arrow press moves the view over a zoomed picture, as a part of the visible box (with Shift: further). */
export const PAN_STEP = 0.15;
export const PAN_STEP_FAR = 0.5;

/** An arrow key's pan [across, down] as a part of the visible box, or null for any other key. */
export function arrowPan(key: string, far = false): [number, number] | null {
  const d = far ? PAN_STEP_FAR : PAN_STEP;
  return key === "ArrowLeft" ? [-d, 0] : key === "ArrowRight" ? [d, 0] : key === "ArrowUp" ? [0, -d] : key === "ArrowDown" ? [0, d] : null;
}
