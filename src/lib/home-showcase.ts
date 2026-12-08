/**
 * What Home shows: which presets, studios, models and skills, and every number it quotes, read
 * from the catalog, the ComfyUI manifest and the skills folder, never typed in. Server only: the page gets slim
 * cards and strings, and the catalog stays here (tests/home-showcase.test.ts checks every id and number).
 */
import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import type { BeforeAfterStill } from "@/components/home/before-after";
import { NAV } from "@/components/nav-items";
import { APPS, EFFECTS, MODELS, MOTIONS, getPreset, isListed, modelCounts } from "@/lib/catalog";
import { CAMERA_MOVES } from "@/lib/catalog/cinema";
import { TEMPLATES } from "@/lib/catalog/marketing";
import type { ModelDef } from "@/lib/catalog/types";
import type { Manifest } from "@/lib/comfy";
import { BENTO_HREFS, homeBento, openModelsOf } from "@/lib/home-bento";
import { coverChip, coverKey, firstOrder, newestCovers, releaseKey, releaseWords, type LeadCover, type LeadRelease, type LeadSlide, type LeadStill } from "@/lib/home-lead";
import { PUBLISHED_PX, presetClipCopies, variantStillCopies } from "@/lib/preset-hd";
import { RELEASE_TITLES } from "@/lib/release-day";
import { NAV_ENTRIES, addedOn, studioCount, visibleTo } from "@/lib/nav-model";
import { HUB_MODES } from "@/lib/hubs";
import { modelHref } from "@/lib/palette-index";
import { cacheLife } from "next/cache";
import { studioCoverCard, toPresetCard } from "@/lib/preset-card-data";
import { PRESET_BEFORE_AFTER } from "@/lib/preset-before-after.generated";
import { onPeak, thumbOf, type PresetCardData } from "@/lib/preset-cards";
import { PRESET_ADDED } from "@/lib/catalog-added.generated";
import { HOME_RELEASE } from "@/lib/home-release";
import { newThisWeek, type NewsItem } from "@/lib/home-news";
import { HOME_COVER_VARIANTS } from "@/lib/home-cover-variants";
import { HOME_BEFORE_AFTER_MORE, HOME_EFFECTS_MORE, HOME_LEAD, HOME_MOTIONS_MORE, HOME_TOP, HOME_REVEALS_MORE } from "@/lib/home-pools";
import { DAY_MS, dayLife, dayRow, utcDay, type DayItem, type HomeCover, type HomeCoverVariant, type RowSpec } from "@/lib/home-rotation";
import { featuredBand } from "@/lib/preset-featured";
import { isStudioCover } from "@/lib/studio-covers";

// The latest release has a module of its own (Home's first screen reads it too); its names stay importable from here.
export { HOME_RELEASE, releaseArtSrc, releaseHref, releasePill, type ReleaseArt } from "@/lib/home-release";

/**
 * Captions and kinds for these presets' tiles elsewhere (a studio's row of examples reads them: studio-examples.ts), in
 * a line that fits a phone's tile (HOME_CAPTION_MAX.wall). Home itself opens on its first screen's grid (home-bento.ts).
 */
export const HOME_WALL = [
  { id: "motion-crane-up", kind: "Camera motion", caption: "Rises over a pink lake" },
  { id: "effect-outfit-switch", kind: "Effect", caption: "Jeans to a ball gown" },
  { id: "app-behind-the-scenes", kind: "App · before → after", caption: "Reveals the film set" },
  { id: "effect-sand-storm", kind: "Effect", caption: "A wall of red sand" },
  { id: "motion-glam", kind: "Camera motion", caption: "A slow arc in gold" },
  { id: "effect-train-rush", kind: "Effect", caption: "A train rushes past" },
  { id: "motion-catwalk", kind: "Camera motion", caption: "Down the runway" },
  { id: "motion-fpv-drone", kind: "Camera motion", caption: "Diving over the cove" },
] as const;

/** The longest caption a wall tile (a phone's, 136 px at 360) and a row's card (two lines) hold whole. */
export const HOME_CAPTION_MAX = { wall: 22, card: 40 };

/**
 * Each card says in a few words what it does (the catalog's description stays its tooltip). Four rows wherever it is a
 * grid: all 24 from xl (six a row), the first 16 from lg (four a row), the first 12 from sm (three a row); a phone's
 * rail has all of them (home-sections.tsx). Premium first, no two alike side by side.
 */
export const HOME_EFFECTS = [
  { id: "effect-nature-bloom", caption: "Flowers overgrow the old station" },
  { id: "effect-wind-to-face", caption: "A gale sweeps back hair and coat" },
  { id: "effect-lens-flare", caption: "An anamorphic flare sweeps the frame" },
  { id: "effect-dirty-lens", caption: "Rain beads on the lens as it drifts" },
  { id: "effect-levitation", caption: "They float up off the dune" },
  { id: "effect-pearl-earring", caption: "Dressed as the Girl with a Pearl Earring" },
  { id: "effect-aquarium", caption: "The room floods into an aquarium" },
  { id: "effect-shadow-smoke", caption: "Ink-dark smoke rises around them" },
  { id: "effect-car-drive", caption: "A drive along the coast road" },
  { id: "effect-building-explosion", caption: "The building behind them explodes" },
  { id: "effect-flood", caption: "Water and candles rise around them" },
  { id: "effect-northern-lights", caption: "An aurora ripples across the sky" },
  { id: "effect-train-rush", caption: "A train rushes past by the mountains" },
  { id: "effect-blue-depth", caption: "She sinks slowly into the deep blue" },
  { id: "effect-contre-jour", caption: "The sun flares behind her in the wheat" },
  { id: "effect-pigeons", caption: "A flock of pigeons bursts up around him" },
  { id: "effect-marble", caption: "She turns to living marble by the sea" },
  { id: "effect-particles", caption: "Her gown streams into glowing particles" },
  { id: "effect-monet-muse", caption: "The garden turns into a Monet painting" },
  { id: "effect-agamemnon", caption: "A bronze-clad king before his army" },
  { id: "effect-silhouette", caption: "Backlit into a glowing silhouette" },
  { id: "effect-ice-rose", caption: "A rose of ice grows in his hands" },
  { id: "effect-diamond", caption: "She crystallizes into faceted diamond" },
  { id: "effect-fairytale-castle", caption: "A castle rises over the lake at dusk" },
];

/**
 * Four rows, as the effects (HOME_EFFECTS). None repeats the first screen: its video tile plays One take.
 */
export const HOME_MOTIONS = [
  { id: "motion-dolly-in", caption: "A slow push in through the library" },
  { id: "motion-classic-static", caption: "Locked off, framed like a painting" },
  { id: "motion-slow-motion", caption: "Every droplet in slow motion" },
  { id: "motion-double-dolly", caption: "Glides along with them, as if floating" },
  { id: "motion-crash-zoom-in", caption: "A crash zoom into the face" },
  { id: "motion-helicopter-shot", caption: "Circles high over the castle" },
  { id: "motion-super-dolly-out", caption: "From a close-up out to the whole valley" },
  { id: "motion-aerial-pullback", caption: "Pulls back to reveal the hedge maze" },
  { id: "motion-car-chasing", caption: "Chasing the car at speed" },
  { id: "motion-crane-over-the-head", caption: "Rises over their head to the view" },
  { id: "motion-lazy-susan", caption: "They turn as if on a turntable" },
  { id: "motion-crane-up", caption: "Rises over a pink salt lake" },
  { id: "motion-super-dolly-in", caption: "From the hangar door to a close-up" },
  { id: "motion-dreamy-flow", caption: "Drifts through the lavender like a dream" },
  { id: "motion-crane-down", caption: "Down from the rooftops to her level" },
  { id: "motion-snorricam", caption: "Locked to her as Paris moves around her" },
  { id: "motion-epic-scale", caption: "A lone figure against vast mountains" },
  { id: "motion-zoom-in", caption: "A slow zoom in on the chess player" },
  { id: "motion-arc-right", caption: "Arcs around him on a Greek hillside" },
  { id: "motion-low-shutter", caption: "Light trails swirl around the carousel" },
  { id: "motion-silent-machine", caption: "A cold, precise slide down the corridor" },
  { id: "motion-overhead", caption: "Turns slowly above the canoe and lilies" },
  { id: "motion-drone-reveal", caption: "Rises to reveal the lagoon and seaplane" },
  { id: "motion-intimate-observer", caption: "Close by his shoulder at the window" },
];

/**
 * The before/after under Apps: the app's HD stills (preset-before-after.generated.ts, at 512, 960 and 1280 px), else its
 * poster as the before and its peak frame as the after. `zoom` enlarges both alike: the sketch is a sheet of paper on
 * white, and its edges would show.
 */
export const HOME_BEFORE_AFTER = [
  { id: "app-sketch-to-real", tags: ["Sketch", "Photo"], zoom: 1.22 },
  { id: "app-relight", tags: ["Overcast", "Golden hour"], zoom: 1.02 },
  { id: "app-makeup-studio", tags: ["Bare", "Evening"], zoom: 1.02 },
] as const;

/**
 * Apps whose clip wipes from before to after: at rest they show the after. Twelve: from xl, six beside the before/after
 * and six in a row under it; four a row from lg, three from sm; a phone's rail has all of them.
 */
export const HOME_REVEALS = [
  { id: "app-outfit-swap", caption: "Wear the outfit from any photo" },
  { id: "app-steal-the-look", caption: "Copy the style of a reference" },
  { id: "app-product-shot", caption: "Your product, relit in a new scene" },
  { id: "app-match-colors", caption: "Take the colors of any photo" },
  { id: "app-outfit-shot", caption: "From a flat lay to a model shoot" },
  { id: "app-color-grading", caption: "A cinematic grade in one click" },
  { id: "app-behind-the-scenes", caption: "The film set behind the shot" },
  { id: "app-age-shift", caption: "The same face, decades older" },
  { id: "app-colorize", caption: "Black and white, now in color" },
  { id: "app-hairstyle-try-on", caption: "Try a new cut and color" },
  { id: "app-chameleon", caption: "The dress turns iridescent" },
  { id: "app-style-snap", caption: "From a sweater to black tie" },
];

/** A page's own card line from the navigation model, so its card says the same on Home and on its area page. */
const modelLine = (href: string) => () => {
  const line = NAV_ENTRIES.find((e) => e.href === href)?.line;
  if (!line) throw new Error(`Home's studio card for ${href} needs a line in the navigation model`);
  return line;
};

/**
 * Studio cards: a real cover (a clip, or a still: Marketing's product shot and Image to 3D's
 * turntable shot) and one line each. Audio’s is the demo its Clean up voice tool opens on (a studio without a cover
 * would show its tools by name: AudioCard). Four rows: all 16 from lg (four a row), the first 8 from sm (two a row); a
 * phone's rail has all of them. The last eight show their own covers (the navigation model's) and lines, premium first:
 * by the featured band of their covers (preset-featured.ts), no two alike side by side.
 */
export const HOME_STUDIOS: { href: string; id?: string; line: (f: HomeFacts) => string }[] = [
  { href: "/cinema", id: "motion-arc-left", line: (f) => `Direct a film shot by shot: camera, lens, light and ${f.cinemaMoves} moves.` },
  // A swap as it happens (studio-covers.ts): the original take, then the swapped one wiped in across it.
  { href: "/genjutsu", id: "genjutsu-lake-swap", line: () => "Keep a clip’s motion. Change what’s in it." },
  { href: "/character-swap", id: "app-character-swap", line: () => "Put your character into whole clips, shot by shot." },
  { href: "/marketing", id: "app-macroshot-product", line: (f) => `From a product link to a finished ad. ${f.adTemplates} ad templates.` },
  { href: "/mixed-media", id: "effect-paper", line: (f) => `Redraw a clip as collage, paper or paint, in ${f.mixedLooks} looks.` },
  { href: "/motion-control", id: "motion-static", line: () => "Give anyone the moves from any clip." },
  { href: "/audio", id: "app-clean-up-voice", line: () => "Voices, music and sound for any clip, made or split apart." },
  // The collectible figure: the first screen's 3D tile plays the turning gown (home-bento.ts), and a clip plays in one place.
  { href: "/image-to-3d", id: "app-3d-figure", line: () => "A photo or a sentence to a 3D model you can spin." },
  { href: "/shorts", id: "motion-catwalk", line: modelLine("/shorts") },
  { href: "/video-edit", id: "effect-outfit-switch", line: modelLine("/video-edit") },
  { href: "/storyboard", id: "app-shots", line: modelLine("/storyboard") },
  { href: "/photodump", id: "app-headshot-generator", line: modelLine("/photodump") },
  { href: "/ads", id: "app-billboard-ad", line: modelLine("/ads") },
  { href: "/reframe", id: "app-expand-image", line: modelLine("/reframe") },
  // Kinetic draws its own cover (studio-covers.ts): Runway Titles at the card's shape, its title cutting in over the gold gown.
  { href: "/kinetic", id: "kinetic-runway-titles", line: () => "Motion graphics in your brand: titles, offers and end cards." },
  { href: "/image", id: "app-poster", line: modelLine("/image") },
];

/** Destinations with a section of their own on Home, so they aren't pills as well. */
export const HOME_OWN_SECTIONS = ["/motions", "/effects", "/apps", "/live-edit"];

/** Live edit's moment on Home: a recorded session plays (no GPU, no requests), with one way in. */
export const HOME_LIVE = {
  href: "/live-edit?from=home",
  title: "Change it as you type",
  line: "Type a change and watch the picture follow, then keep adding to the words. Nothing blurs, however many changes you make.",
};

export const HOME_BODY_DOUBLE = {
  href: "/apps/app-body-double?from=home",
  title: "A 3D body double for everyone in the shot",
  line: "Every person in a photo or a clip becomes their double, clothes and hair included, with a full 3D body you can animate. Or go live with your camera, right in the browser.",
};

/** Assist's starter skills, as its empty chat lists them first (assist-view.tsx). */
export const HOME_SKILLS = ["product-photoshoot", "ugc-video", "thumbnail-generation", "faceless-video", "short-film", "localization"];

/**
 * "Just added", newest first: only the ones in the catalog and not hidden show, so a model shows the day its
 * branch merges. Fewer than 6 left, the catalog's newest other open models fill in (newOpenModels).
 */
export const HOME_NEW_OPEN = [
  "oss-minimax-h3",
  "oss-qwen-image-21",
  "oss-ideogram-4",
  "oss-krea2-realism",
  "oss-fibo2-dev",
  "oss-moss-image",
  "oss-ltx25",
  "oss-wan-move",
  "oss-void-remove",
  "oss-dbs-separate",
  "oss-trellis2",
  "oss-pixal3d",
  "oss-qwen-layered",
  "oss-stable-audio-3",
  "oss-triposplat",
];

/**
 * The chips under the composer. Each fills it with a prompt in the spirit of the pictures on this page (Relight under
 * Apps among them); nothing runs until Start. Whoever runs the studio gets Assist's chip in
 * place of the last (home-view.tsx): only the owner can use Assist.
 */
export const HOME_TRY = [
  {
    mode: "image",
    label: "Gold sequins on a sea cliff",
    prompt: "Editorial fashion photo of a model in a gold sequin dress and a flowing gold cape on a white cliff above a turquoise bay, golden hour",
  },
  {
    mode: "video",
    label: "Drone dive over a turquoise cove",
    prompt: "FPV drone dives off a limestone cliff and skims a turquoise cove past a white yacht, bright morning sun",
  },
  { mode: "edit", label: "Make it golden hour", prompt: "Make it golden hour: warm low sun, long soft shadows and a glowing sky" },
  {
    mode: "image",
    label: "Silk on a pink salt lake",
    prompt: "Editorial fashion photo of a model in a yellow silk slip dress on a white salt road across a pink salt lake, bright sun",
  },
] as const;

export interface HomeFacts {
  /** Models a visitor can pick that run on their own GPU (modelCounts().open). */
  openModels: number;
  workflows: number;
  originals: number;
  /** Models that run only in the cloud, through the viewer's own fal.ai or Replicate key (modelCounts().cloud). */
  partners: number;
  presets: number;
  apps: number;
  motions: number;
  effects: number;
  /** Every place to create from the navigation: Create (but Home) and Studios. */
  destinations: number;
  cinemaMoves: number;
  adTemplates: number;
  mixedLooks: number;
  audioTools: number;
  skills: number;
}

/** "130+": the open models rounded down to ten, so it never overstates. */
export const roundedDown = (n: number) => `${Math.floor(n / 10) * 10}+`;

const isOpen = (m: ModelDef) => m.engine === "open" || !!m.engines?.includes("open");

/** A preset's card, resting on its peak frame when it has one (onPeak). */
export function homeCard(id: string): PresetCardData {
  const p = getPreset(id);
  // A studio's own cover (studio-covers.ts) where no preset has the id: Genjutsu's group swap.
  const card = p ? toPresetCard(p) : studioCoverCard(id);
  if (!card) throw new Error(`Home names ${id}, which isn't in the catalog or a studio's cover`);
  return onPeak(card);
}

/** Where a preset's card opens: an app's own page, else the Video studio with it picked. */
export const presetHref = (id: string) => (id.startsWith("app-") ? `/apps/${id}` : `/video?preset=${id}`);

const navItems = (label: string) => NAV.find((g) => g.label === label)?.items ?? [];
/** The places to create: Create's, the studios and Fuobe FX's (its studios moved there from Studios, its page first). */
const placeItems = () => [...navItems("Create"), ...navItems("Studios"), ...navItems("Fuobe FX")];
export const navLabel = (href: string) => placeItems().find((i) => i.href === href)?.label ?? href;

/** The navigation's places to create, but Home. */
export const homeDestinations = () => placeItems().filter((i) => i.href !== "/");

/** The places to create that have no card or section of their own on Home, in the navigation's order. */
export const homePills = () =>
  homeDestinations()
    .filter((i) => !HOME_OWN_SECTIONS.includes(i.href) && !HOME_STUDIOS.some((s) => s.href === i.href))
    .map((i) => ({ href: i.href, label: i.label }));

/**
 * The Just added models: the list's live ones, then, while fewer than 6, the newest other open models by the day each went
 * live (ModelDef.added: the ones still New first, then the next newest), so the row is never empty. No clock: Home's
 * prerendered page shows the same row whatever day it is.
 */
export function newOpenModels(models: ModelDef[] = MODELS) {
  const live = (m: ModelDef | undefined): m is ModelDef => !!m && !m.hidden && isOpen(m);
  const listed = HOME_NEW_OPEN.map((id) => models.find((m) => m.id === id)).filter(live);
  const more =
    listed.length < 6
      ? models
          .filter((m) => live(m) && m.vendor !== "Fuobe Original" && !m.name.includes("(") && !listed.includes(m))
          .sort((a, b) => (b.added ?? "").localeCompare(a.added ?? ""))
      : [];
  return [...listed, ...more].slice(0, 8).map((m) => ({ id: m.id, name: m.name, vendor: m.vendor, kind: m.kind, tagline: m.tagline, href: modelHref(m) }));
}

/** The Audio card's words: five of the studio's tools by name, then how many more it has. */
export function audioTools() {
  const named = ["speech", "dialogue", "music", "sfx", "split"].flatMap((id) => HUB_MODES.audio.filter((m) => m.id === id).map((m) => m.label));
  return { named, more: HUB_MODES.audio.length - named.length };
}

/** A JSON file's contents, or null when it's missing or unreadable (as the About page reads it). */
async function readJson<T>(text: Promise<string>): Promise<T | null> {
  try {
    return JSON.parse(await text) as T;
  } catch {
    return null;
  }
}

/** The skills folder: how many skills there are, and the starters' titles (each SKILL.md's metadata.title). */
async function readSkills() {
  const dir = path.join(process.cwd(), "skills");
  const names = await fs.readdir(dir, { withFileTypes: true }).then(
    (all) => all.filter((d) => d.isDirectory()).map((d) => d.name),
    () => [] as string[],
  );
  const has = await Promise.all(names.map((n) => fs.access(path.join(dir, n, "SKILL.md")).then(() => n, () => null)));
  const titles = await Promise.all(
    HOME_SKILLS.map(async (name) => {
      const text = await fs.readFile(path.join(dir, name, "SKILL.md"), "utf8").catch(() => "");
      return { name, title: /^\s+title:\s*(.+)$/m.exec(text)?.[1].trim() };
    }),
  );
  return { count: has.filter(Boolean).length, starters: titles.flatMap((t) => (t.title ? [{ name: t.name, title: t.title }] : [])) };
}

/** A preset's card showing another cover of it (a row's variant, HOME_COVER_VARIANTS), resting where that one rests. */
function withCover(card: PresetCardData, cover: HomeCover | undefined): PresetCardData {
  if (!cover) return card;
  return { ...card, preview: { ...card.preview, poster: cover.poster, video: cover.video, rest: cover.rest } };
}

/** A row's card with its short line (and the day's cover, when it shows a variant). */
const captioned = ({ id, caption, cover }: DayItem<{ id: string; caption: string }>) => ({ card: withCover(homeCard(id), cover), caption });

/** A before/after pair: the app's HD stills (else its poster and peak frame), its tab's thumb and the words on each side. */
function beforeAfterPair({ id, tags, zoom }: { id: string; tags: readonly string[]; zoom: number }) {
  const card = homeCard(id);
  const v = PRESET_BEFORE_AFTER[id];
  const still = (side: "before" | "after"): BeforeAfterStill =>
    v
      ? {
          src: `/previews/presets/ba/512/${id}-${side}.jpg?v=${v}`,
          hd: { 960: `/previews/presets/ba/960/${id}-${side}.jpg?v=${v}`, 1280: `/previews/presets/ba/1280/${id}-${side}.jpg?v=${v}` },
        }
      : { src: side === "before" ? card.preview.poster : (card.preview.rest?.src ?? card.preview.poster) };
  return { id, name: card.name, before: still("before"), after: still("after"), thumb: thumbOf(card.preview.poster), tags: [...tags], zoom, href: presetHref(id) };
}

/**
 * What Home shows that changes only with a deploy, from its first screen down, computed once per build (the page stays
 * prerendered), so it's kept for as long as Next keeps anything ("max"). The preset rows are the day's: homeDay.
 */
export async function homeShowcase() {
  "use cache";
  cacheLife("max");
  const [manifest, skills] = await Promise.all([
    readJson<Manifest>(fs.readFile(path.join(process.cwd(), "workflows", "comfyui", "manifest.json"), "utf8")),
    readSkills(),
  ]);
  const workflows = manifest?.workflows ?? [];
  const visible = MODELS.filter(isListed);
  const counts = modelCounts();
  const facts: HomeFacts = {
    openModels: counts.open,
    workflows: workflows.length,
    originals: visible.filter((m) => m.vendor === "Fuobe Original").length,
    partners: counts.cloud,
    presets: APPS.length + MOTIONS.length + EFFECTS.length,
    apps: APPS.length,
    motions: MOTIONS.length,
    effects: EFFECTS.length,
    destinations: homeDestinations().length,
    cinemaMoves: CAMERA_MOVES.length,
    adTemplates: TEMPLATES.filter((t) => !t.ownerOnly).length,
    mixedLooks: EFFECTS.filter((e) => e.category === "Mixed Media").length,
    audioTools: HUB_MODES.audio.length,
    skills: skills.count,
  };
  const bento = await homeBento({
    studios: studioCount(),
    apps: facts.apps,
    effectsAndMotions: facts.effects + facts.motions,
    motions: facts.motions,
    openModels: facts.openModels,
    imageModels: openModelsOf("image"),
    videoModels: openModelsOf("video"),
    models3d: openModelsOf("model3d"),
    soundTools: facts.audioTools,
  });
  return {
    facts,
    bento,
    // /apps' Start here: the Apps section's own lists (Home's picks the rest of them by the day: homeDay).
    reveals: HOME_REVEALS.map(captioned),
    beforeAfter: HOME_BEFORE_AFTER.map(beforeAfterPair),
    studios: HOME_STUDIOS.map((s) => ({ href: s.href, label: navLabel(s.href), line: s.line(facts), card: s.id ? homeCard(s.id) : undefined })),
    audioTools: audioTools(),
    pills: homePills(),
    newModels: newOpenModels(),
    skills: skills.starters,
  };
}

/**
 * Today, as the number of the UTC day. Kept until the next UTC midnight (dayLife), so Home's prerendered page is made
 * again by itself then, with the new day's rows: the first visit after midnight waits for it, and every visit that day
 * sees the same page.
 */
export async function homeToday(): Promise<number> {
  "use cache";
  const now = Date.now();
  const { revalidate, expire } = dayLife(now);
  cacheLife({ stale: 300, revalidate, expire });
  return utcDay(now);
}

/** What a preset is like, for "no two alike side by side": its category. */
const alike = (id: string) => getPreset(id)?.category ?? id;

/** Each row's lead items, its pool (its other items and HOME_*_MORE) and how many it shows. */
export function homeRowSpecs() {
  const spec = <T extends { id: string }>(row: keyof typeof HOME_LEAD, list: readonly T[], more: readonly T[], extra?: Partial<RowSpec<T>>): RowSpec<T> => ({
    row,
    lead: list.slice(0, HOME_LEAD[row]),
    // Only premium covers take turns on Home (a hand-picked list may hold a lower one: it stays where it is listed elsewhere).
    pool: [...list.slice(HOME_LEAD[row]), ...more].filter((it) => featuredBand(it.id) <= HOME_TOP_BAND),
    show: list.length,
    top: HOME_TOP[row],
    ...extra,
  });
  type Captioned = { id: string; caption: string };
  const caption: Partial<RowSpec<Captioned>> = { variants: HOME_COVER_VARIANTS, withVariant: (it, v) => ({ ...it, caption: v.caption }) };
  return {
    effects: spec<Captioned>("effects", HOME_EFFECTS, HOME_EFFECTS_MORE, caption),
    motions: spec<Captioned>("motions", HOME_MOTIONS, HOME_MOTIONS_MORE, caption),
    reveals: spec<Captioned>("reveals", HOME_REVEALS, HOME_REVEALS_MORE, caption),
    beforeAfter: spec<{ id: string; tags: readonly string[]; zoom: number }>("beforeAfter", HOME_BEFORE_AFTER, HOME_BEFORE_AFTER_MORE),
  };
}

/** What a model is, on its line in New this week. */
const MODEL_KIND: Record<string, string> = { image: "Image model", video: "Video model", audio: "Audio model", model3d: "3D model" };
const PRESET_KIND: Record<string, string> = { app: "App", motion: "Camera motion", effect: "Effect" };
const FEATURE_KIND: Record<string, string> = { studio: "Studio", create: "Tool", tool: "Tool" };

/**
 * Everything that may be news, each with the day it came in: studios and tools with a New badge (everyone's), open models
 * (the latest release on its release day), and presets with a premium cover (the upper bands of the featured order).
 */
export function newsCandidates(): NewsItem[] {
  return (news ??= readNews());
}
let news: NewsItem[] | undefined;

function readNews(): NewsItem[] {
  const features = NAV_ENTRIES.flatMap((e): NewsItem[] => {
    const added = addedOn(e);
    const kind = FEATURE_KIND[e.kind];
    if (!added || !kind || !visibleTo(e, undefined)) return [];
    const cover = e.cover && (getPreset(e.cover) || isStudioCover(e.cover)) ? homeCard(e.cover) : undefined;
    return [{ href: e.href, name: e.label, kind, added, ...(cover ? { thumb: thumbOf(cover.preview.rest?.src ?? cover.preview.poster) } : { icon: e.icon }) }];
  });
  const live = (m: ModelDef) => !m.hidden && isOpen(m) && m.vendor !== "Fuobe Original" && !m.name.includes("(") && !!MODEL_KIND[m.kind];
  const models = MODELS.flatMap((m): NewsItem[] => {
    const added = m.id === HOME_RELEASE.modelId ? HOME_RELEASE.released : m.added;
    return added && live(m) ? [{ href: modelHref(m), name: m.name, kind: MODEL_KIND[m.kind], added, icon: m.kind }] : [];
  });
  const presets = [...APPS, ...MOTIONS, ...EFFECTS].flatMap((p): NewsItem[] => {
    const added = PRESET_ADDED[p.id];
    if (!added || featuredBand(p.id) > HOME_TOP_BAND) return [];
    const card = homeCard(p.id);
    if (!card.preview.video) return [];
    return [{ href: presetHref(p.id), name: p.name, kind: PRESET_KIND[p.id.split("-")[0]] ?? "Preset", added, thumb: thumbOf(card.preview.rest?.src ?? card.preview.poster) }];
  });
  // A preset's new cover on Home (HOME_COVER_VARIANTS), from the day it came in, with its own still.
  const covers = HOME_COVER_VARIANTS.flatMap((v): NewsItem[] => {
    const p = getPreset(v.id);
    return p ? [{ href: presetHref(v.id), name: p.name, kind: "New cover", added: v.added, thumb: thumbOf(v.cover.rest?.src ?? v.cover.poster) }] : [];
  });
  return [...features, ...models, ...presets, ...covers];
}

/** The lowest band of the featured order (preset-featured.ts) a cover on Home may come from: the last one is never on Home. */
export const HOME_TOP_BAND = 2;

/** A cover's still for the lead tile: its copies (preset-hd.ts) and the published file itself. */
function leadStill(still: string): LeadStill {
  const copies = variantStillCopies(still, thumbOf(still));
  return copies ? { ...copies, fallback: still } : { avif: [], jpeg: [{ src: still, w: PUBLISHED_PX }], fallback: still };
}

/**
 * Home's lead tile on `day` (src/lib/home-lead.ts): the newest covers (newestCovers), each with its preset's name and
 * page, and the latest release's words by the 30-day rule, in the order everyone gets first (firstOrder). The release's
 * pictures are the first screen's own (homeBento). No covers that day: the release alone.
 */
export function homeLead(day: number, variants: readonly HomeCoverVariant[] = HOME_COVER_VARIANTS): LeadSlide[] {
  const covers = newestCovers(variants, day).flatMap((v): LeadCover[] => {
    const p = getPreset(v.id);
    if (!p) return [];
    const kind = PRESET_KIND[v.id.split("-")[0]] ?? "Preset";
    const cta = "Try it now";
    return [
      {
        kind: "cover",
        key: coverKey(v),
        href: presetHref(v.id),
        label: `${p.name}, new ${kind.toLowerCase()}: ${v.caption}. ${cta}`,
        chip: coverChip(v.added),
        meta: kind,
        title: p.name,
        line: v.caption,
        cta,
        still: leadStill(v.cover.rest?.src ?? v.cover.poster),
        clip: v.cover.video ? presetClipCopies(v.cover.video).at(-1)!.src : undefined,
        start: v.cover.rest?.from ?? 0,
      },
    ];
  });
  const model = MODELS.find((m) => m.id === HOME_RELEASE.modelId);
  const words = releaseWords({ released: HOME_RELEASE.released, name: HOME_RELEASE.name, kind: (model && MODEL_KIND[model.kind]) ?? "Open model" }, day * DAY_MS);
  const release: LeadRelease = {
    kind: "release",
    key: releaseKey(HOME_RELEASE.modelId),
    href: BENTO_HREFS.release,
    label: `${HOME_RELEASE.name}${words.isNew ? ", new" : ""}: try it now`,
    chip: words.chip,
    meta: words.meta,
    title: RELEASE_TITLES.later,
    cta: "Try it now",
  };
  const byKey = new Map<string, LeadSlide>([...covers.map((c) => [c.key, c] as const), [release.key, release]]);
  return firstOrder(
    covers.map((c) => c.key),
    release.key,
  ).map((k) => byKey.get(k)!);
}

/** Home's rows for one day (homeToday): each row's leads and the day's pick, New this week, and the lead tile's slides. */
export function homeDay(day: number) {
  const rows = homeRowSpecs();
  return {
    effects: dayRow(rows.effects, day, alike, featuredBand).map(captioned),
    motions: dayRow(rows.motions, day, alike, featuredBand).map(captioned),
    reveals: dayRow(rows.reveals, day, alike, featuredBand).map(captioned),
    beforeAfter: dayRow(rows.beforeAfter, day, alike, featuredBand).map(beforeAfterPair),
    news: newThisWeek(newsCandidates(), day),
    lead: homeLead(day),
  };
}

export type HomeShowcase = Awaited<ReturnType<typeof homeShowcase>> & ReturnType<typeof homeDay>;
