import type { Generation, Operation, OutputFile } from "./catalog/types";

/** Pictures made by changing the picture they were given (its first image): Compare shows the two. */
export const IMAGE_COMPARE_OPS: ReadonlySet<Operation> = new Set<Operation>([
  "edit",
  "inpaint",
  "outpaint",
  "upscale-image",
  "bg-remove",
  "face-swap",
  "grade",
  "relight",
  "color-match",
  "vectorize",
  "overlay",
  "face-mosaic",
  "watermark-remove",
  "body-capture",
]);

/**
 * Clips made by changing the clip they were given, moment for moment. Not a clip that only guides the run (motion
 * transfer, reference clips), one that goes on from it (Extend, a new scene) or one whose sound or lips are the change.
 */
export const VIDEO_COMPARE_OPS: ReadonlySet<Operation> = new Set<Operation>([
  "upscale-video",
  "v2v",
  "reframe",
  "relight-video",
  "remove-object",
  "video-swap",
  "video-insert",
  "sdr-to-hdr",
  "export-video",
  "restore-video",
  "face-fix-video",
  "tone-video",
  "scene-edit",
  "color-match",
  "bg-remove-video",
  "depth-video",
  "captions",
  "face-swap",
]);

export interface CompareSource {
  url: string;
  /** Where in the source the result starts (seconds): a run on a part of a clip. */
  start: number;
}

/** What output `o` of `g` can be compared with: the picture or clip it was made from, when it is a changed copy of it. */
export function compareSource(g: Pick<Generation, "op" | "request">, o: Pick<OutputFile, "kind">): CompareSource | undefined {
  const inputs = g.request?.inputs;
  if (o.kind === "image" && IMAGE_COMPARE_OPS.has(g.op)) {
    const url = inputs?.images?.[0];
    return url ? { url, start: 0 } : undefined;
  }
  if (o.kind === "video" && VIDEO_COMPARE_OPS.has(g.op)) {
    const url = inputs?.video ?? inputs?.videos?.[0];
    const at = Number(g.request?.params?.startTime);
    return url ? { url, start: Number.isFinite(at) && at > 0 ? at : 0 } : undefined;
  }
  return undefined;
}
