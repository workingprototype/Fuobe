import type { HomeCoverVariant } from "@/lib/home-rotation";

/**
 * Covers added after a preset's own, each from its day: it shows first in its row for its first days (FRESH_DAYS),
 * then takes turns with the preset's own cover. Its files are in public/previews/presets/variants/: a still with its
 * 320 px copy in thumbs/ next to it, and a clip, each URL with its version.
 */
export const HOME_COVER_VARIANTS: HomeCoverVariant[] = [];
