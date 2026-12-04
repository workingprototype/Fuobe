import type { MediaKind } from "./catalog/types";

const EXT_KIND: [RegExp, MediaKind][] = [
  [/\.(mp4|webm|mov|m4v)$/i, "video"],
  [/\.(mp3|wav|ogg|flac|m4a|aac|opus|aif|aiff|caf|wma|amr)$/i, "audio"],
  [/\.(txt|srt|vtt)$/i, "text"],
  [/\.(glb|gltf)$/i, "model3d"],
];

/** What a file is, by its type (or its extension when the browser gives none). Anything else counts as an image. */
export const kindOfFile = (f: Pick<File, "type" | "name">): MediaKind => {
  if (f.type.startsWith("video/")) return "video";
  if (f.type.startsWith("audio/")) return "audio";
  if (f.type.startsWith("image/")) return "image";
  if (f.type.startsWith("text/")) return "text";
  return EXT_KIND.find(([re]) => re.test(f.name))?.[1] ?? "image";
};
