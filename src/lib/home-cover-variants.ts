import type { HomeCoverVariant } from "@/lib/home-rotation";

/**
 * Covers added after a preset's own, each from its day: it shows first in its row for its first days (FRESH_DAYS),
 * then takes turns with the preset's own cover. Its files are in public/previews/presets/variants/: a still with its
 * 320 px copy in thumbs/ next to it, and a clip, each URL with its version.
 */
export const HOME_COVER_VARIANTS: HomeCoverVariant[] = [
  {"id":"effect-nature-bloom","cover":{"poster":"/previews/presets/variants/effect-nature-bloom-20261205.jpg?v=84bd4a09","video":"/previews/presets/variants/effect-nature-bloom-20261205.mp4?v=c5fd09b7","rest":{"src":"/previews/presets/variants/effect-nature-bloom-20261205.jpg?v=84bd4a09","at":3.5625,"from":0.2708}},"caption":"Wisteria and roses fill the ballroom","added":"2026-12-05"},
  {"id":"effect-wind-to-face","cover":{"poster":"/previews/presets/variants/effect-wind-to-face-20261205.jpg?v=4bf2b604","video":"/previews/presets/variants/effect-wind-to-face-20261205.mp4?v=384fb2be","rest":{"src":"/previews/presets/variants/effect-wind-to-face-20261205.jpg?v=4bf2b604","at":3.5625,"from":0.3542}},"caption":"A gale whips her hair in the lavender","added":"2026-12-05"},
  {"id":"effect-lens-flare","cover":{"poster":"/previews/presets/variants/effect-lens-flare-20261206.jpg?v=05a378c6","video":"/previews/presets/variants/effect-lens-flare-20261206.mp4?v=1c35ee5b","rest":{"src":"/previews/presets/variants/effect-lens-flare-20261206.jpg?v=05a378c6","at":3.5625,"from":1.1042}},"caption":"A flare streaks past her over Hong Kong","added":"2026-12-06"},
  {"id":"effect-dirty-lens","cover":{"poster":"/previews/presets/variants/effect-dirty-lens-20261207.jpg?v=2467d66f","video":"/previews/presets/variants/effect-dirty-lens-20261207.mp4?v=0848be66","rest":{"src":"/previews/presets/variants/effect-dirty-lens-20261207.jpg?v=2467d66f","at":3.5625,"from":0.4375}},"caption":"Rain smears the lens above the city","added":"2026-12-07"},
  {"id":"motion-double-dolly","cover":{"poster":"/previews/presets/variants/motion-double-dolly-20261207.jpg?v=8ad1ca08","video":"/previews/presets/variants/motion-double-dolly-20261207.mp4?v=61027e55"},"caption":"Floats down the wisteria tunnel","added":"2026-12-07"},
  {"id":"motion-crash-zoom-in","cover":{"poster":"/previews/presets/variants/motion-crash-zoom-in-20261208.jpg?v=552bdf17","video":"/previews/presets/variants/motion-crash-zoom-in-20261208.mp4?v=edf47ec0"},"caption":"A crash zoom to her face on the avenue","added":"2026-12-08"},
  {"id":"effect-pearl-earring","cover":{"poster":"/previews/presets/variants/effect-pearl-earring-20261209.jpg?v=2043b819","video":"/previews/presets/variants/effect-pearl-earring-20261209.mp4?v=0b9e3f64","rest":{"src":"/previews/presets/variants/effect-pearl-earring-20261209.jpg?v=2043b819","at":3.5625,"from":0.4375}},"caption":"She becomes a Golden Age oil portrait","added":"2026-12-09"},
];
