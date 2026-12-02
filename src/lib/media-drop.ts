/** Plain helpers for the shared drop zone (components/av/media-drop.tsx). */
import type { MediaKind } from "./catalog/types";
import type { DraggedMedia } from "./media-drag";

/** A file's name from its address, decoded ("/api/files/ab/clip%201.mp4" → "clip 1.mp4"); undefined when it has none. */
export function fileNameOf(url: string): string | undefined {
  const last = url.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    return decodeURIComponent(last) || undefined;
  } catch {
    return last || undefined;
  }
}

const NOUNS: Record<MediaKind, [only: string, drop: string]> = {
  image: ["Image", "a photo"],
  video: ["Video", "a clip"],
  audio: ["Audio", "a sound file"],
  text: ["Text", "a .txt or .srt file"],
  model3d: ["3D", "a .glb file"],
};

const joinOr = (words: string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

/** What a drop that takes `kinds` says when it is given something else ("Audio or video only — drop a sound file or a clip here"). */
export function wrongKindsMessage(kinds: readonly MediaKind[]): string {
  const only = kinds.map((k, i) => (i ? NOUNS[k][0].toLowerCase() : NOUNS[k][0]));
  return `${joinOr(only)} only — drop ${joinOr(kinds.map((k) => NOUNS[k][1]))} here`;
}

export interface DroppedFile {
  ref: string;
  preview: string;
  kind: MediaKind;
  name?: string;
  source: "generation";
}

/** A result dragged onto a drop that takes `kinds`: attached by its address; "wrong" when it's another kind; null for no result. */
export function droppedResult(m: DraggedMedia | null, kinds: readonly MediaKind[]): DroppedFile | "wrong" | null {
  if (!m) return null;
  if (!kinds.includes(m.kind)) return "wrong";
  return { ref: m.url, preview: m.url, kind: m.kind, name: fileNameOf(m.url), source: "generation" };
}
