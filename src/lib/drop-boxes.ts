/** Plain helpers for files dropped or pasted on the page outside any box (components/use-newest-empty-box.ts). */
import type { MediaKind } from "./catalog/types";

/** A drop box or slot on the page, as the page-wide drop and paste see it. */
export interface DropBox {
  /** What it takes (a slot whose `takes` widens it still names its own kind here). */
  kinds: readonly MediaKind[];
  /** Empty: it can take a file now. */
  empty: boolean;
  /** Several files at once. */
  multiple?: boolean;
  /** Whether it takes this file (by default: the file's kind is one of `kinds`). */
  accepts?: (f: File) => boolean;
}

/**
 * The box a drop or paste outside every box goes to: the newest empty one (boxes in the order they became empty, newest
 * last) that takes one of the files, with the files it takes (all of them when it takes several, else the first).
 */
export function pickBox<B extends DropBox>(boxes: readonly B[], files: readonly File[], kindOf: (f: File) => MediaKind): { box: B; files: File[] } | null {
  if (!files.length) return null;
  for (let i = boxes.length - 1; i >= 0; i--) {
    const box = boxes[i];
    if (!box.empty) continue;
    const fit = files.filter((f) => (box.accepts ? box.accepts(f) : box.kinds.includes(kindOf(f))));
    if (fit.length) return { box, files: box.multiple ? fit : fit.slice(0, 1) };
  }
  return null;
}

const PLURAL: Record<MediaKind, string> = { image: "photos", video: "clips", audio: "sound files", text: "text files", model3d: "3D files" };
const ONE: Record<MediaKind, string> = { image: "photo", video: "clip", audio: "sound file", text: "text file", model3d: "3D file" };

const joinOr = (words: string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

/**
 * What a drop no box took says: the boxes of its kind are all filled ("To use this photo, replace or remove the one
 * here"), or what the page takes ("This page takes photos or clips"). Null on a page with no boxes (nothing to say).
 */
export function pageTakesMessage(boxes: readonly DropBox[], kind: MediaKind): string | null {
  if (!boxes.length) return null;
  if (boxes.some((b) => b.kinds.includes(kind))) return `To use this ${ONE[kind]}, replace or remove the one here`;
  const kinds = [...new Set(boxes.flatMap((b) => b.kinds))];
  return `This page takes ${joinOr(kinds.map((k) => PLURAL[k]))}`;
}

/** The next step for a file over the size limit, by its kind: what makes it fit. */
export function tooBigMessage(kind: MediaKind, maxMb: number): { title: string; description: string } {
  const title = `That ${ONE[kind]} is over ${maxMb} MB`;
  const description =
    kind === "video"
      ? "A shorter part, or the clip exported at 1080p, fits: add that one."
      : kind === "image"
        ? "Saved as a JPG or at a smaller size, it fits: add that one."
        : kind === "audio"
          ? "Saved as an MP3, it fits: add that one."
          : "A smaller copy fits: add that one.";
  return { title, description };
}
