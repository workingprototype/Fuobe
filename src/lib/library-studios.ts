/** The Library's Studio filter: the studios by the features their runs carry (src/lib/studios.ts), named as they are. */

export interface StudioFilter {
  id: string;
  label: string;
  /** Features, `x*` a prefix (GET /api/generations?features=). */
  features: string[];
}

export const STUDIO_FILTERS: StudioFilter[] = [
  { id: "image", label: "Image", features: ["image", "character:*"] },
  { id: "edit", label: "Edit", features: ["edit"] },
  { id: "video", label: "Video", features: ["video", "motion:*", "effect:*"] },
  { id: "lipsync", label: "Lipsync & avatars", features: ["lipsync"] },
  { id: "upscale", label: "Upscale", features: ["upscale", "fps-boost", "sdr-to-hdr", "export-video"] },
  { id: "audio", label: "Audio", features: ["audio", "translate", "transcribe", "song-tools"] },
  { id: "motion-control", label: "Motion control", features: ["motion-control"] },
  { id: "video-edit", label: "Edit video", features: ["video-edit"] },
  { id: "extend", label: "Extend video", features: ["extend"] },
  { id: "reframe", label: "Reframe", features: ["reframe"] },
  { id: "video-tools", label: "Video tools", features: ["video-tools"] },
  { id: "apps", label: "Apps", features: ["app:*"] },
];

export const studioFilter = (id: string | null | undefined): StudioFilter | undefined => STUDIO_FILTERS.find((s) => s.id === id);

const matches = (feature: string, pattern: string) => (pattern.endsWith("*") ? feature.startsWith(pattern.slice(0, -1)) : feature === pattern);

/** The studios that made something, with how many runs each (from the facets' per-feature counts), in the list's order. */
export function studioCounts(features: { id: string; count: number }[] | undefined): (StudioFilter & { count: number })[] {
  return STUDIO_FILTERS.map((s) => ({ ...s, count: (features ?? []).reduce((n, f) => n + (s.features.some((p) => matches(f.id, p)) ? f.count : 0), 0) })).filter((s) => s.count > 0);
}
