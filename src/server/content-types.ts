import "server-only";

/** A stored file's type from its name's extension: how every stored file is served, and how it is kept in S3-compatible storage. */

const TYPE_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  txt: "text/plain",
  srt: "application/x-subrip",
  vtt: "text/vtt",
  json: "application/json",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  ply: "model/ply",
  spz: "model/x-spz",
  ksplat: "model/x-ksplat",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  exr: "image/x-exr",
  zip: "application/zip",
};

export function contentTypeFor(fileName: string, fallback = "application/octet-stream"): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return TYPE_BY_EXT[ext] ?? fallback;
}
