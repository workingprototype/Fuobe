/**
 * Home's rows beyond their lead items: the presets each row picks from day by day (home-rotation.ts), with the short line
 * each card shows (HOME_CAPTION_MAX.card). Premium covers only: each has a finished cover and ranks in the upper bands of
 * the featured order (tests/home-rotation.test.ts). A row's own list in home-showcase.ts gives its lead items, and its
 * other items join this pool.
 */
import type { HomeCoverVariant } from "@/lib/home-rotation";

/** How many of each row's own items (home-showcase.ts) show first every day. */
export const HOME_LEAD = { effects: 4, motions: 4, reveals: 3, beforeAfter: 1 } as const;
/**
 * How many of the day's picks after them come from the pool's first band (preset-featured.ts), so each row's first cards
 * where it's widest are first-band covers: Effects' first six, Camera motions' first twelve, the six beside the
 * before/after and the before/after's first two.
 */
export const HOME_TOP = { effects: 2, motions: 8, reveals: 3, beforeAfter: 1 } as const;

export const HOME_EFFECTS_MORE = [
  { id: "effect-freezing", caption: "Frost spreads over her by the river" },
  { id: "effect-turning-metal", caption: "His skin turns to liquid chrome" },
  { id: "effect-cyborg", caption: "Her cheek opens onto glowing circuits" },
  { id: "effect-floral-eyes", caption: "Flowers bloom across her eyes" },
  { id: "effect-tiny-planet", caption: "The fields curl into a tiny planet" },
  { id: "effect-raven-transition", caption: "A flock of ravens bursts around her" },
  { id: "effect-ballet", caption: "An arabesque in a sunlit studio" },
  { id: "effect-mystification", caption: "Golden runes circle her by the stones" },
  { id: "effect-superstar", caption: "Stage lights reveal a superstar" },
  { id: "effect-akrill", caption: "Sunflowers in thick acrylic strokes" },
  { id: "effect-bubbles", caption: "Soap bubbles drift over the terrace" },
  { id: "effect-canvas", caption: "A sail at sea, painted on canvas" },
  { id: "effect-fragments", caption: "The walls break into shards around him" },
  { id: "effect-lava", caption: "His outline glows like flowing magma" },
  { id: "effect-modern", caption: "Bold color fields around a white suit" },
  { id: "effect-multiverse", caption: "Three of her, each in another style" },
  { id: "effect-noir", caption: "Blind-slat shadows in black and white" },
  { id: "effect-overexposed", caption: "Sun-bleached pastels on a salt lake" },
  { id: "effect-random-glow", caption: "Colored glow pulses around the sax" },
  { id: "effect-sketch", caption: "Redrawn in pencil lines by the river" },
  { id: "effect-vintage", caption: "Faded 8mm film on a boat at sea" },
  { id: "effect-practicals", caption: "Lit only by the lamps in the room" },
  { id: "effect-film-colors", caption: "Graded like 35mm motion-picture film" },
  { id: "effect-candy-pink", caption: "Pastel pink washes over the beach" },
  { id: "effect-nostalgic-blue", caption: "Faded film blues along the seafront" },
  { id: "effect-soft-palette", caption: "Soft pastels under the bougainvillea" },
  { id: "effect-crimson-vigil", caption: "Deep reds fill the candlelit cloister" },
  { id: "effect-bleach-bypass", caption: "Silvery, hard contrast by the plane" },
  { id: "effect-bleached-warm", caption: "Sun-washed gold on a desert road" },
  { id: "effect-classic-bw", caption: "Classic black and white on old streets" },
  { id: "effect-cold-steel", caption: "Steel-blue light on a fencer" },
  { id: "effect-hyper-neon", caption: "Magenta and cyan glow on the rooftop" },
  { id: "effect-teal-orange-epic", caption: "Teal and orange over the sea cliffs" },
  { id: "effect-lime-jam", caption: "Acid-green tint on an art deco street" },
  { id: "effect-sodium-decay", caption: "Orange streetlight on wet cobbles" },
];

export const HOME_MOTIONS_MORE = [
  { id: "motion-glam", caption: "A slow arc around a gold gown" },
  { id: "motion-fpv-drone", caption: "Dives off the cliff over the cove" },
  { id: "motion-tracking", caption: "Tracks her as she rows at dawn" },
  { id: "motion-car-grip", caption: "Rides along the side of the car" },
  { id: "motion-documentary-snap", caption: "Snap zooms on the sushi chef" },
  { id: "motion-zoom-out", caption: "Zooms out to the ice and penguins" },
  { id: "motion-crash-zoom-out", caption: "Snaps out to the flamingo lagoon" },
  { id: "motion-rapid-zoom-out", caption: "Out from the kayak to the ice floes" },
  { id: "motion-dolly-zoom-in", caption: "A vertigo push down the long hall" },
  { id: "motion-eyes-in", caption: "Rushes in to his eyes in the snow" },
  { id: "motion-mouth-in", caption: "In to her lips at the microphone" },
  { id: "motion-through-object-out", caption: "Back out through the doorway" },
  { id: "motion-jib-up", caption: "Rises to the sea behind him" },
  { id: "motion-pan", caption: "Pans across the icebergs to her" },
  { id: "motion-dolly-left", caption: "Slides past him through the gallery" },
  { id: "motion-truck-left", caption: "Trucks past the temple pillars" },
  { id: "motion-bts", caption: "Behind the scenes of the shoot" },
  { id: "motion-action-run", caption: "He sprints at the lens in a tuxedo" },
  { id: "motion-robo-arm", caption: "A robotic sweep onto the dessert" },
  { id: "motion-timelapse-glam", caption: "Hair and makeup change in a timelapse" },
  { id: "motion-roll-transition", caption: "Rolls through the frame to a new place" },
  { id: "motion-flying-cam-transition", caption: "Lifts off the pier and flies away" },
  { id: "motion-zoom", caption: "A long zoom on the rider at the butte" },
  { id: "motion-dolly-out", caption: "Back from him to the vineyard terraces" },
  { id: "motion-rapid-zoom-in", caption: "Zooms fast to the cheetah" },
  { id: "motion-through-object-in", caption: "Through the moon gate to the garden" },
  { id: "motion-bullet-time", caption: "Frozen mid-leap as the camera sweeps" },
  { id: "motion-lazy-orbit", caption: "A slow orbit by the alpine lake" },
  { id: "motion-jib-down", caption: "Down through the lanterns to her" },
  { id: "motion-pedestal-down", caption: "Lowers through the pink courtyard" },
  { id: "motion-pan-left", caption: "Pans with the elephants at sunset" },
  { id: "motion-pan-right", caption: "Pans along the river and karst peaks" },
  { id: "motion-dolly-right", caption: "Glides along the lunch table" },
  { id: "motion-truck-right", caption: "Trucks past the snow leopard" },
  { id: "motion-whip-pan", caption: "Whips across the frontier street" },
  { id: "motion-dutch-angle", caption: "Tilts into the engine room" },
  { id: "motion-hero-cam", caption: "Rises into a hero shot at sunset" },
  { id: "motion-head-tracking", caption: "Leads her through the lamp bazaar" },
  { id: "motion-impossible-camera", caption: "Weaves through glass to her at the bar" },
  { id: "motion-kiss", caption: "Circles a kiss on the lake terrace" },
  { id: "motion-ski-carving", caption: "Follows her carving down the slope" },
  { id: "motion-snowboard-carving", caption: "Rides a deep carve in the sun" },
  { id: "motion-boxing", caption: "Up close with the boxer in the ring" },
];

export const HOME_REVEALS_MORE = [
  { id: "app-face-swap", caption: "A new face, same pose and light" },
  { id: "app-skin-enhancer", caption: "Skin retouched, still natural" },
  { id: "app-expression-edit", caption: "The same face, now smiling" },
  { id: "app-what-s-next", caption: "What happens next: a whale breaches" },
  { id: "app-zoom-out", caption: "The frame opens onto the fjord" },
  { id: "app-product-360", caption: "The heel turns on a turntable" },
  { id: "app-photo-to-3d", caption: "A photo becomes a 3D figure" },
  { id: "app-giant-product", caption: "A lipstick towers over the city" },
  { id: "app-video-face-swap", caption: "A new face in a moving clip" },
  { id: "app-clipcut", caption: "One selfie, a run of outfit changes" },
  { id: "app-urban-cuts", caption: "Outfit changes on a neon street" },
  { id: "app-sticker-match-cut", caption: "A sparkling sticker match-cut" },
  { id: "app-remove-background", caption: "A clean cutout in one click" },
  { id: "app-upscale", caption: "Sharper and larger, every detail" },
  { id: "app-breakdown", caption: "An outfit split into labeled pieces" },
];

/** The before/after's other pairs: each app's HD stills, the words on each side, and how much both are enlarged. */
export const HOME_BEFORE_AFTER_MORE = [
  { id: "app-tap-to-recolor", tags: ["Ivory", "Emerald"], zoom: 1.02 },
  { id: "app-match-lighting", tags: ["Soft light", "Sunlit"], zoom: 1.02 },
  { id: "app-ai-stylist", tags: ["Plain", "Styled"], zoom: 1.02 },
  { id: "app-commercial-faces", tags: ["Selfie", "Studio"], zoom: 1.02 },
  { id: "app-restore-photo", tags: ["Faded", "Restored"], zoom: 1.02 },
  { id: "app-object-remover", tags: ["Passer-by", "Clear"], zoom: 1.02 },
  { id: "app-virtual-try-on", tags: ["T-shirt", "Gown"], zoom: 1.02 },
  { id: "app-packshot", tags: ["In the room", "Packshot"], zoom: 1.02 },
];

/**
 * Covers added after a preset's own, each from its day: it shows first in its row for its first days (FRESH_DAYS),
 * then takes turns with the preset's own cover. Its files follow the covers' (a still with its 320 px copy in thumbs/
 * next to it, a clip, and the frame it rests on), each URL with its version.
 */
export const HOME_COVER_VARIANTS: HomeCoverVariant[] = [];
