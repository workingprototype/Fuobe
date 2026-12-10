"use client";

import Link from "next/link";
import { Cloud, Cpu, Heart, Lock, Search, Sparkles, X } from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readStoredList, useStoredList } from "@/components/studio/stored-list";
import { FAVOURITE_PRESETS, FAVOURITES_TAB, galleryFrom, galleryQuery, gridStep, pickIn, RECENT_PRESETS, shownTab } from "@/lib/preset-lists";
import { CardPending, IntentLink } from "@/components/intent-link";
import { PRESET_ICONS } from "@/components/preset-icons";
import { FavouriteButton, useFavouritePresets } from "@/components/preset-favourite";
import { PresetPreview, usePreviewPlayback } from "@/components/preset-preview";
import { GALLERY_GRID } from "@/components/skeletons";
import { onAttr, TAB_PILL, TabRow, useFadeOn } from "@/components/ui/tab-row";
import { useProgressive } from "@/components/use-progressive";
import { CardChip, badgeKey, parseBadgeKey } from "@/components/gpu/readiness-chip";
import { useGpuBadges } from "@/hooks/use-gpu";
import { usePoolRules, useTryFree } from "@/hooks/use-pool-rules";
import { presetOwnSetup } from "@/lib/pool-rules";
import { OwnSetupChip } from "@/components/own-setup";
import type { OwnSetup } from "@/lib/own-setup";
import { useEngineMode, useHydrated, useStatus, useViewer } from "@/lib/api";
import { categoryFrom, skippedInAll } from "@/lib/gallery-category";
import { matchesSearch, previewFlip, readMoreTap, searchText, TAP_TO_READ, type PresetCardData } from "@/lib/preset-cards";
import { cn } from "@/lib/utils";

/** A tiny label shown on hover/focus (CSS only: a gallery has hundreds of these). */
function EngineChip({ engine }: { engine: "cloud" | "open" }) {
  const label = engine === "cloud" ? "Runs on cloud models" : "Runs on open-source models";
  const Icon = engine === "cloud" ? Cloud : Cpu;
  return (
    <span role="img" aria-label={label} className="group/eng pointer-events-auto relative grid size-5 place-items-center rounded-full bg-black/35 text-white">
      <Icon className="size-3" />
      <span
        aria-hidden
        className="pointer-events-none absolute right-0 bottom-full z-10 mb-1.5 rounded-md bg-tooltip px-2 py-1 text-[11px] whitespace-nowrap text-tooltip-foreground opacity-0 shadow-soft transition-opacity group-hover/eng:opacity-100"
      >
        {engine === "cloud" ? "Cloud" : "Open source"}
      </span>
    </span>
  );
}

export const PresetCard = memo(function PresetCard({
  preset,
  href,
  compact,
  bare,
  caption,
  place,
  sizes,
  engine,
  gpu,
  gpuName,
  setup,
  favourite,
  onFavourite,
}: {
  preset: PresetCardData;
  href: string;
  compact?: boolean;
  /** The picture, the name and the description only: no category icon or engine chips (Home's rows). */
  bare?: boolean;
  /** A short line in place of the description (Home's rows); the description stays the tooltip. */
  caption?: string;
  /** Where in the shared cycle its clip starts when it plays by itself (PresetPreview). */
  place?: number;
  /** How wide its picture shows (PresetPreview). */
  sizes?: string;
  /** Settings → Engine mode: with one engine locked in, the other's chip would suggest a route the user turned off. */
  engine?: "cloud" | "open";
  /** Its state on the viewer's GPU (a badge as one string, badgeKey), or none. */
  gpu?: string;
  gpuName?: string;
  /** It runs on the visitor's own GPU only (the hosted-run rules keep it off this studio's GPUs): its label. */
  setup?: OwnSetup | null;
  /** The galleries: a heart by its name (on hover with a mouse, always on touch), kept in this browser. */
  favourite?: boolean;
  onFavourite?: (id: string) => void;
}) {
  const badge = engine !== "cloud" ? parseBadgeKey(gpu) : null;
  // Hosted runs on, and this preset runs on this studio's GPUs for the viewer: the card says it can be tried there.
  const card = useTryFree();
  const tryFree = card && card.runs(preset) && !badge && !setup ? card.text : null;
  const Icon = PRESET_ICONS[preset.icon] ?? Sparkles;
  const { ref, playing, asked, handlers } = usePreviewPlayback<HTMLAnchorElement>(preset.id, preset.preview);
  const [more, setMore] = useState(false);
  const link = (
    // Prefetched on hover or touch, not on sight: a gallery shows hundreds of these.
    <IntentLink
      ref={ref}
      href={href}
      {...handlers}
      data-grid-card
      className="group/card card-motion card-fill flex min-w-0 flex-col gap-2 rounded-xl p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="card-cover relative aspect-[4/3] overflow-hidden rounded-lg bg-muted">
        <PresetPreview preview={preset.preview} hue={preset.hue} playing={playing} asked={asked} place={place} sizes={sizes} flip={previewFlip(preset)} />
        {!bare && (
          <>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/40 to-transparent" />
            <span className="pointer-events-none absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-md bg-black/30 text-white">
              <Icon className="size-3.5" />
            </span>
            <span className="pointer-events-none absolute right-1.5 bottom-1.5 flex gap-1">
              {/* With one engine every card runs on it: a chip only where cards differ. */}
              {!engine && preset.cloud && <EngineChip engine="cloud" />}
              {!engine && preset.open && <EngineChip engine="open" />}
            </span>
          </>
        )}
        {preset.top && (
          <span className="absolute top-1.5 left-1.5 rounded-[4px] bg-highlight px-1 text-[10px] font-semibold text-highlight-foreground">Popular</span>
        )}
        {badge && (
          <span className="pointer-events-none absolute top-1.5 right-1.5">
            <CardChip badge={badge} gpu={gpuName} />
          </span>
        )}
        {setup && !badge && (
          <span className="pointer-events-none absolute top-1.5 right-1.5 max-w-[calc(100%-0.75rem)]">
            <OwnSetupChip setup={setup} className="bg-background/90" />
          </span>
        )}
        {tryFree && (
          <span data-try-free className="pointer-events-none absolute top-1.5 right-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10.5px] font-semibold text-primary-foreground">
            {tryFree}
          </span>
        )}
        <CardPending />
      </div>
      <div className="min-w-0 px-0.5">
        <p className={cn("truncate text-[13px] font-medium", onFavourite && "pr-6")}>{preset.name}</p>
        {!compact && (
          // Two lines hold the card's place in the grid and stay inside the card on hover (a panel over the next
          // row read as broken); the full text is the tooltip and the preset's own page. A phone has no tooltip: a
          // tap on the text opens it in place (readMoreTap), so the gallery stays even until someone asks.
          <p
            title={preset.description}
            data-more={more || undefined}
            onClick={(e) => {
              const next = readMoreTap(e.currentTarget, more, window.matchMedia(TAP_TO_READ).matches);
              if (next === null) return;
              e.preventDefault();
              setMore(next);
            }}
            className={cn("text-[12px] leading-snug text-muted-foreground", !more && "line-clamp-2")}
          >
            {caption ?? preset.description}
          </p>
        )}
      </div>
    </IntentLink>
  );
  if (!onFavourite) return link;
  // Beside the card's link, not in it (no button inside a link), on its name's line: the card's width sets where that is.
  return (
    <div className="group/fav @container relative min-w-0">
      {link}
      <FavouriteButton
        on={!!favourite}
        name={preset.name}
        onToggle={() => onFavourite(preset.id)}
        className={cn(
          "absolute top-[calc(75cqw+0.5px)] right-0.5 pointer-coarse:top-[calc(75cqw-7.5px)]",
          !favourite && "pointer-fine:opacity-0 pointer-fine:group-hover/fav:opacity-100 pointer-fine:focus-visible:opacity-100",
        )}
      />
    </div>
  );
});

type RunsOn = "all" | "cloud" | "open";
const RUNS_ON: { value: RunsOn; label: string; icon?: typeof Cloud }[] = [
  { value: "all", label: "All" },
  { value: "cloud", label: "Cloud", icon: Cloud },
  { value: "open", label: "Open source", icon: Cpu },
];

/** "Runs on: All · Cloud · Open source", as a radio group with arrow-key support. */
function RunsOnControl({ value, onChange, locked, owner }: { value: RunsOn; onChange: (v: RunsOn) => void; locked?: "cloud" | "open"; owner: boolean }) {
  // Only the owner has Settings → Engine mode; with one engine there is nothing for a visitor to pick.
  if (locked && !owner) return null;
  if (locked)
    return (
      <Link
        href="/settings#engine"
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-muted px-3 text-[13px] text-muted-foreground hover:text-foreground"
        title="Set in Settings → Engine mode"
      >
        <Lock className="size-3.5" /> {locked === "open" ? "Open source only" : "Cloud only"}
      </Link>
    );
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span id="runs-on-label" className="text-[12px] whitespace-nowrap text-muted-foreground">
        Runs on
      </span>
      <div
        role="radiogroup"
        aria-labelledby="runs-on-label"
        className="flex h-9 items-center rounded-full bg-muted p-0.5"
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const i = RUNS_ON.findIndex((o) => o.value === value);
          const next = RUNS_ON[(i + (e.key === "ArrowRight" ? 1 : RUNS_ON.length - 1)) % RUNS_ON.length];
          onChange(next.value);
          (e.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus();
        }}
      >
        {RUNS_ON.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            tabIndex={value === o.value ? 0 : -1}
            data-value={o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring min-[360px]:px-2.5 sm:px-3",
              value === o.value && "bg-background text-foreground shadow-soft",
            )}
          >
            {o.icon && <o.icon className="size-3.5" />}
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A card that opens a tool of its own (Live edit), shown before the presets: the same card chrome, its own link. Only
 * on the All tab with no search, or when the search matches its words; never when the gallery shows cloud tools only.
 */
export interface LinkCard {
  href: string;
  title: string;
  line: string;
  /** More words a search finds it by. */
  words?: string;
  badge?: string;
  /** Its picture: a node (a playing demo), drawn in the card's 4:3 frame. */
  cover: React.ReactNode;
}

function LeadingCard({ card }: { card: LinkCard }) {
  return (
    <Link href={card.href} className="group/card card-motion card-fill flex min-w-0 flex-col gap-2 rounded-xl p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring" data-leading-card data-grid-card>
      <div className="card-cover relative aspect-[4/3] overflow-hidden rounded-lg bg-muted">
        {/* In a fragment of its own: a cover that a server page hands over has no key, and here it is one of a list. */}
        <>{card.cover}</>
        {card.badge && <span className="pointer-events-none absolute top-1.5 right-1.5 rounded-full bg-highlight px-1.5 py-0.5 text-[10.5px] font-semibold text-highlight-foreground">{card.badge}</span>}
      </div>
      <div className="min-w-0 px-0.5 pb-0.5">
        <p className="truncate text-[14px] font-medium">{card.title}</p>
        <p className="line-clamp-2 text-[12.5px] text-muted-foreground">{card.line}</p>
      </div>
    </Link>
  );
}

/** The presets this browser ran last (newest first), as small cards above the tabs. */
/**
 * Before the first paint, marks the gallery's box when this browser keeps recents or favourites among its presets
 * (data-recents, data-favs): their row and tab have their room from the start, so nothing moves once they show.
 */
export function galleryListsScript(ids: readonly string[]): string {
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `(function(){try{var r=document.currentScript&&document.currentScript.parentElement;if(!r)return;var ids={};${json(ids)}.forEach(function(i){ids[i]=1});function has(k){try{var l=JSON.parse(localStorage.getItem(k)||"[]");return Array.isArray(l)&&l.some(function(x){return ids[x]===1})}catch(e){return false}}if(has(${json(RECENT_PRESETS)}))r.setAttribute("data-recents","");if(has(${json(FAVOURITE_PRESETS)}))r.setAttribute("data-favs","")}catch(e){}})()`;
}

/** The room the Recently used row takes, before it shows (one card's height, unseen). */
function RecentRoom() {
  return (
    <div aria-hidden className="invisible hidden min-w-0 space-y-1 [[data-recents]_&]:block">
      <p className="text-[12px] font-medium">Recently used</p>
      <div className="flex gap-1 pb-1">
        <span className="flex w-28 shrink-0 flex-col gap-1 p-1">
          <span className="aspect-[4/3] w-full" />
          <span className="truncate px-0.5 text-[12px] font-medium">&nbsp;</span>
        </span>
      </div>
    </div>
  );
}

function RecentRow({ presets, href }: { presets: PresetCardData[]; href: string }) {
  return (
    <section aria-labelledby="recently-used" className="min-w-0 space-y-1">
      <h2 id="recently-used" className="text-[12px] font-medium text-muted-foreground">
        Recently used
      </h2>
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
        {presets.map((p) => (
          <Link
            key={p.id}
            href={href.replace("{id}", p.id)}
            className="flex w-28 shrink-0 flex-col gap-1 rounded-lg p-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="relative aspect-[4/3] w-full overflow-hidden rounded-md bg-muted">
              <PresetPreview preview={p.preview} hue={p.hue} playing={false} sizes="112px" flip={previewFlip(p)} />
            </span>
            <span className="truncate px-0.5 text-[12px] font-medium">{p.name}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

const FIRST_PAGE = 30;
const PAGE = 40;

const GRID = GALLERY_GRID;

export function PresetGallery({
  presets,
  categories,
  href,
  noun = "presets",
  leading,
  skipInAll,
}: {
  /** In the order the All view shows them (featuredGallery): a category or a search keeps it. */
  presets: PresetCardData[];
  /** The category tabs, in catalog order. */
  categories: string[];
  /** "{id}" is replaced with the preset id. */
  href: string;
  /** Plural shown in the result count, e.g. "effects". */
  noun?: string;
  /** Tools of their own shown first (LinkCard). */
  leading?: LinkCard[];
  /** Presets the page already shows above (an area's Start here): left out of the All view until a search or a category. */
  skipInAll?: string[];
}) {
  const [cat, setCat] = useState("All");
  const [q, setQ] = useState("");
  // A link to a category (/motions?category=Orbit) or a search (?q=) opens on it: read once before the first paint, so
  // the page stays prerendered (no search params at render).
  useLayoutEffect(() => {
    const from = galleryFrom(location.search);
    const asked = from.category === FAVOURITES_TAB ? FAVOURITES_TAB : categoryFrom(location.search, categories);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the address once mounted, before the first paint
    if (asked !== "All") setCat(asked);
    if (from.q) setQ(from.q);
  }, [categories]);
  // This browser's favourites and recently used presets of this gallery.
  const [favs, toggleFav] = useFavouritePresets();
  const [recents] = useStoredList(RECENT_PRESETS);
  const favList = useMemo(() => pickIn(favs, presets), [favs, presets]);
  const recentList = useMemo(() => pickIn(recents, presets).slice(0, 8), [recents, presets]);
  const favSet = useMemo(() => new Set(favs), [favs]);
  // The Favourites tab goes with its last favourite (a link to it with none opens All).
  const view = shownTab(cat, favList.length);
  // ...and stays All once it has gone, however it went (here, on the preset's page, in another tab): a new heart later
  // doesn't switch the view. Read from storage, not the first render's empty list.
  useEffect(() => {
    const next = shownTab(cat, pickIn(readStoredList(FAVOURITE_PRESETS), presets).length);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the stored list, which changes outside React
    if (next !== cat) setCat(next);
  }, [cat, favList.length, presets]);
  // The view goes in the address (replaced, not added), so Back from a card returns to it.
  useEffect(() => {
    const t = setTimeout(() => {
      const next = galleryQuery(location.search, view, q);
      if (next !== location.search) window.history.replaceState(null, "", `${location.pathname}${next}${location.hash}`);
    }, 250);
    return () => clearTimeout(t);
  }, [view, q]);
  const [runsOnChoice, setRunsOn] = useState<RunsOn>("all");
  // For a viewer with no GPU of its own (hosted runs), a preset only this studio's GPUs could run, and which they keep
  // off, stays with what runs it (its own-setup label, src/lib/pool-rules.ts): Run then opens that setup.
  const rules = usePoolRules();
  // "both" until hydrated, so the server HTML and the first client render agree.
  const mode = useEngineMode();
  const locked = mode === "both" ? undefined : mode;
  const runsOn: RunsOn = locked ?? runsOnChoice;
  const query = useDeferredValue(q.trim().toLowerCase());

  const index = useMemo(() => presets.map((p) => [p, searchText(p)] as const), [presets]);
  // Favourites is always in the row, shown once it holds one (before the first paint too: data-favs), so the row
  // doesn't move.
  const cats = useMemo(() => [FAVOURITES_TAB, "All", ...categories], [categories]);
  const list = useMemo(() => {
    const fits = ([p, text]: (typeof index)[number]) => (!query || matchesSearch(text, query)) && (runsOn === "all" || p[runsOn]);
    // Favourites in the order they were hearted (newest first).
    if (view === FAVOURITES_TAB) return pickIn(favs, index.filter(fits).map(([p]) => p));
    return skippedInAll(
      index.filter((e) => (view === "All" || e[0].category === view) && fits(e)).map(([p]) => p),
      skipInAll,
      view !== "All" || !!query,
    );
  }, [index, view, favs, query, runsOn, skipInAll]);
  // Cards render a page at a time; a new filter starts from the first page again. The count is kept for Back.
  const { shown, hasMore, moreFrom, sentinel, left } = useProgressive(list.length, `${view}|${query}|${runsOn}`, FIRST_PAGE, PAGE, `fuobe.galleryShown.${noun}`);
  const grid = useRef<HTMLDivElement>(null);
  // A category tapped: its cards fade in (they are there at once).
  useFadeOn(grid, view);

  const stale = q.trim().toLowerCase() !== query;
  const lead = (leading ?? []).filter((c) => view === "All" && runsOn !== "cloud" && (!query || matchesSearch(`${c.title} ${c.line} ${c.words ?? ""}`.toLowerCase(), query)));
  /** The cards in the grid, in order (the arrow keys and Enter in the search move between them). */
  const cards = () => [...(grid.current?.querySelectorAll<HTMLElement>("[data-grid-card]") ?? [])];
  const onGridKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = cards();
    const at = all.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    const cols = getComputedStyle(e.currentTarget).gridTemplateColumns.split(" ").filter(Boolean).length;
    const to = gridStep(at, e.key, all.length, cols);
    if (to === at) return;
    e.preventDefault();
    all[to].focus();
    all[to].scrollIntoView({ block: "nearest" });
  };
  // A heart taken off in Favourites takes its card away: the focus goes to the heart now in its place (or the one
  // before), or to All once the last has gone.
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null);
  const favState = useRef({ view, list, favSet });
  useEffect(() => {
    favState.current = { view, list, favSet };
  });
  const onFavourite = useCallback(
    (id: string) => {
      const s = favState.current;
      if (s.view === FAVOURITES_TAB && s.favSet.has(id)) refocus.current = s.list.findIndex((p) => p.id === id);
      toggleFav(id);
    },
    [toggleFav],
  );
  useLayoutEffect(() => {
    const at = refocus.current;
    if (at == null) return;
    refocus.current = null;
    const hearts = [...(grid.current?.querySelectorAll<HTMLElement>("[data-fav]") ?? [])];
    const to = view === FAVOURITES_TAB && hearts.length ? hearts[Math.min(at, hearts.length - 1)] : root.current?.querySelector<HTMLElement>('[data-cat="All"]');
    to?.focus();
  }, [list, view]);
  const listsScript = useMemo(() => galleryListsScript(presets.map((p) => p.id)), [presets]);
  // What the top bar may have fetched already is read once hydrated: the page hydrates as the server drew it (none known).
  const hydrated = useHydrated();
  // One fetch of the viewer's chips (the GPU pre-flight); each card gets one string.
  const badgesData = useGpuBadges().data;
  const viewerData = useViewer().data;
  const statusData = useStatus().data;
  const badges = hydrated ? badgesData : undefined;
  const viewer = hydrated ? viewerData : undefined;
  const visitor = !!viewer && viewer.publicSignup && !viewer.owner;
  // Hosted runs: everything here runs without a GPU of one's own, so there is no "Connect your GPU to see" line.
  const hosted = hydrated && !!statusData?.viewer?.hosted;

  return (
    // The script below sets data-recents / data-favs before hydration.
    <div ref={root} suppressHydrationWarning className="space-y-4" data-recents={recentList.length ? "" : undefined} data-favs={favList.length ? "" : undefined}>
      <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: listsScript }} />
      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                // Enter goes to the first result, once the list has caught up with the words.
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                requestAnimationFrame(() => requestAnimationFrame(() => cards()[0]?.focus()));
              }}
              placeholder={`Search ${presets.length} ${noun}`}
              aria-label={`Search ${noun}`}
              className="h-9 w-full rounded-full border bg-background pr-9 pl-9 text-[14px] outline-none placeholder:text-subtle-foreground focus:border-primary focus:ring-4 focus:ring-brand-faint pointer-coarse:h-11 pointer-coarse:pr-12 [&::-webkit-search-cancel-button]:hidden"
            />
            {q && (
              <button
                type="button"
                onClick={() => setQ("")}
                className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:right-0 pointer-coarse:size-11"
                aria-label="Clear search"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          {/* On the narrowest phones the count goes under Runs on. */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 sm:ml-auto sm:flex-nowrap sm:justify-end">
            <span className="order-last ml-auto text-[12px] whitespace-nowrap text-muted-foreground tabular-nums sm:order-first sm:mr-2 sm:ml-0" aria-live="polite">
              {list.length === presets.length || (view === "All" && !query && runsOn === "all") ? `${presets.length} ${noun}` : `${list.length} of ${presets.length}`}
            </span>
            <RunsOnControl value={runsOn} onChange={setRunsOn} locked={locked} owner={!!viewer?.owner} />
          </div>
        </div>
        {/* Its line is kept (unseen) until the viewer and its chips are known, so the strip and grid don't move when it comes. */}
        {!hosted && (!viewer || (visitor && (!badges || (!badges.connected && !badges.off)))) && (
          <p className={cn("text-[13px] text-muted-foreground", !(visitor && badges) && "invisible", !viewer && "[html[data-viewer='owner']_&]:hidden")} aria-hidden={!(visitor && badges) || undefined}>
            <Link href="/connect" tabIndex={visitor && badges ? undefined : -1} className="font-medium text-brand-text underline-offset-2 hover:underline">
              Connect your GPU
            </Link>{" "}
            to see what runs on it.
          </p>
        )}
        {recentList.length > 0 ? <RecentRow presets={recentList} href={href} /> : <RecentRoom />}
        <TabRow
          role="group"
          aria-label="Categories"
          // From sm up every category shows (wrapped): a mouse can't scroll a row whose scrollbar is hidden.
          className="sm:flex-wrap sm:overflow-visible"
        >
          {cats.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={view === c}
              data-cat={c}
              onFocus={(e) => e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
              onClick={(e) => {
                setCat(c);
                e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
              }}
              className={cn(TAB_PILL, c === FAVOURITES_TAB && !favList.length && "hidden [[data-favs]_&]:inline-flex")}
              {...onAttr(view === c)}
            >
              {c === FAVOURITES_TAB && <Heart className="size-3.5 fill-current" aria-hidden />}
              {c}
            </button>
          ))}
        </TabRow>
      </div>
      {list.length || lead.length ? (
        <>
          <div ref={grid} onKeyDown={onGridKeys} className={cn(GRID, "transition-opacity", stale && "opacity-70")}>
            {lead.map((c) => (
              <LeadingCard key={c.href} card={c} />
            ))}
            {list.slice(0, shown).map((p) => (
              <PresetCard
                key={p.id}
                preset={p}
                href={href.replace("{id}", p.id)}
                engine={locked}
                gpu={p.open ? badgeKey(badges?.presets[p.id]) : undefined}
                gpuName={badges?.gpu}
                setup={presetOwnSetup(rules, p)}
                favourite={favSet.has(p.id)}
                onFavourite={onFavourite}
              />
            ))}
          </div>
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                ref={sentinel}
                type="button"
                onClick={(e) => moreFrom(e, grid.current)}
                className="h-9 rounded-full border bg-background px-4 text-[13px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Show more · {left} left
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="py-16 text-center">
          <p className="font-heading text-[22px]">{query ? `No matches for “${q.trim()}”` : `No ${noun} here`}</p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {runsOn !== "all" && !locked ? "Show all, or clear the filters." : "Try another word or category."}
          </p>
          <button
            type="button"
            onClick={() => {
              setQ("");
              setCat("All");
              if (!locked) setRunsOn("all");
            }}
            className="mt-4 h-8 rounded-full border px-3 text-[13px] font-medium hover:bg-accent"
          >
            Clear filters
          </button>
        </div>
      )}
    </div>
  );
}
