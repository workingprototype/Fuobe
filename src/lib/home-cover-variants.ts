import type { HomeCoverVariant } from "@/lib/home-rotation";

/**
 * Covers added after a preset's own, each from its day: it shows first in its row for its first days (FRESH_DAYS),
 * then takes turns with the preset's own cover. Its files are in public/previews/presets/variants/: a still with its
 * 320 px copy in thumbs/ next to it, and a clip, each URL with its version.
 */
export const HOME_COVER_VARIANTS: HomeCoverVariant[] = [
  {"id":"effect-nature-bloom","cover":{"poster":"/previews/presets/variants/effect-nature-bloom-20261205.jpg?v=84bd4a09","video":"/previews/presets/variants/effect-nature-bloom-20261205.mp4?v=c5fd09b7","rest":{"src":"/previews/presets/variants/effect-nature-bloom-20261205.jpg?v=84bd4a09","at":3.5625,"from":0.2708}},"caption":"Wisteria and roses fill the ballroom","added":"2026-12-05"},
  {"id":"effect-wind-to-face","cover":{"poster":"/previews/presets/variants/effect-wind-to-face-20261205.jpg?v=4bf2b604","video":"/previews/presets/variants/effect-wind-to-face-20261205.mp4?v=384fb2be","rest":{"src":"/previews/presets/variants/effect-wind-to-face-20261205.jpg?v=4bf2b604","at":3.5625,"from":0.3542}},"caption":"A gale whips her hair in the lavender","added":"2026-12-05"},
];
