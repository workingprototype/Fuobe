"use client";

import { useQuery } from "@tanstack/react-query";
import { Command as CommandPrimitive } from "cmdk";
import { Loader2, Search, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Dialog as DialogPrimitive } from "radix-ui";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSkills } from "@/components/assist/hooks";
import { Kbd } from "@/components/ui/kbd";
import { toast } from "sonner";
import { signInHref, signOut, useEngineMode, useGenerations, useModelAccess, useRunningGenerations, useHydrated, useViewer } from "@/lib/api";
import type { Generation } from "@/lib/catalog/types";
import { indexEntries, KIND_LABELS, skillEntries } from "@/lib/command-search";
import { isActive, jobKey } from "@/lib/job-watch";
import { useModKey } from "@/lib/keys";
import { withoutInputs } from "@/lib/input-address";
import { newestFirst } from "@/lib/nav-explore";
import {
  entriesFor,
  entry,
  LAUNCHER_GROUPS,
  launcherEntries,
  NOTIFICATIONS_ACTION,
  SHORTCUTS_ACTION,
  SIGN_OUT_ACTION,
  studioCount,
  SYSTEM_THEME_ACTION,
  visibleTo,
  type LauncherGroupId,
  type NavEntry,
  type ViewerKind,
} from "@/lib/nav-model";
import { isExternal, isThemeAction, navSearchEntries, searchNav, type NavHit, type SearchResult } from "@/lib/nav-search";
import { noNotificationsWords, useNotificationPrefs } from "@/lib/notification-prefs";
import { studioHrefFor } from "@/lib/run-trouble";
import { cn } from "@/lib/utils";
import { onAttr, TAB_PILL, TabRow } from "@/components/ui/tab-row";
import { exploredEntry, useRecent } from "./explore-tracker";
import { useViewerKind } from "./nav-ui";
import { fetchPaletteIndex, PALETTE_INDEX_KEY, useSearchPalette, type PaletteScope, type PaletteSession } from "./search-context";
import { AlsoTile, BestRow, HitRow, RecentRow, ResultActionRow, sectionHeading, StudioTile } from "./search-results";
import { currentOpenResult, resultActionHits, useOpenResult } from "@/lib/open-result";
import type { OutputActionId } from "@/lib/output-actions";
import { goToHash, samePageHash } from "@/components/use-hash-anchor";
import { paletteKey } from "@/lib/palette-keys";

/*
 * The search palette: one field that finds every studio, tool, app, camera motion, effect, model, setting and recent
 * creation by what you want to make ("ad for my perfume"), and below it every studio at once, filtered by goal. A
 * dialog over the page on a laptop; the whole screen on a phone. Loaded on its own (search-context.tsx).
 */

// The viewer is only needed once a recent creation is opened from the palette.
const Viewer = lazy(() => import("@/components/studio/viewer").then((m) => ({ default: m.Viewer })));

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Enter and Space belong to a button inside the palette, not to the list's selected row (cmdk acts on Enter). */
const keepKeys = (e: React.KeyboardEvent) => {
  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
};

const focusRing = "nav-focus";

/** On the page and shown (a launcher link is gone once the launcher closes). */
function shownEl(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.getClientRects().length > 0;
}

/**
 * Focus back to what had it when the palette opened; when that is hidden now (a link of the launcher, which closed),
 * to the Studios button, else to the page.
 */
export function returnFocus(el: Element | null) {
  const to = shownEl(el) ? el : [...document.querySelectorAll("[data-studios-trigger]")].find(shownEl) ?? document.getElementById("content");
  to?.focus({ preventScroll: true });
}

export function SearchPalette({ session, onClose, takeReturn }: { session: PaletteSession; onClose: () => void; takeReturn: () => Element | null }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const { openShortcuts } = useSearchPalette();
  const notifications = useNotificationPrefs();
  const owner = useViewerKind() === "owner";
  const [viewing, setViewing] = useState<Generation | null>(null);
  // Set when the palette closes onto something else (a page, the viewer): focus stays with that.
  const leaving = useRef(false);
  // An action of the result open in the viewer, run once the palette has closed and focus is back in the viewer.
  const pendingAction = useRef<OutputActionId | null>(null);

  // Esc with words typed clears them (PaletteBody says whether it did); with none it closes.
  const clearTyped = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const pick = useCallback(
    (href: string, id?: string, newTab?: boolean) => {
      onClose();
      if (isThemeAction(href)) return setTheme(resolvedTheme === "dark" ? "light" : "dark");
      if (href === SYSTEM_THEME_ACTION) return setTheme("system");
      if (href === SIGN_OUT_ACTION) return void signOut();
      if (href === NOTIFICATIONS_ACTION) return toggleNotifications(notifications, owner);
      if (href === SHORTCUTS_ACTION) {
        leaving.current = true;
        return openShortcuts();
      }
      if (isExternal(href)) return void window.open(href, "_blank", "noopener,noreferrer");
      // Ctrl+Enter (⌘Enter): a page opens in a new tab and this one stays as it was, focus back where it was.
      if (newTab && !samePageHash(href, window.location) && id !== "signup" && id !== "login") return void window.open(href, "_blank", "noopener");
      leaving.current = true;
      // A section of this page (Settings → Paid APIs while on Settings): as a link to it, so a folded section opens.
      const hash = samePageHash(href, window.location);
      if (hash) return goToHash(hash);
      // Signing up or in comes back to this page.
      if (id === "signup" || id === "login") return router.push(signInHref(id, withoutInputs(`${location.pathname}${location.search}`)));
      router.push(href);
    },
    [onClose, router, resolvedTheme, setTheme, notifications, owner, openShortcuts],
  );
  const openRecent = useCallback(
    (g: Generation) => {
      leaving.current = true;
      onClose();
      setViewing(g);
    },
    [onClose],
  );
  const runAction = useCallback(
    (id: OutputActionId) => {
      pendingAction.current = id;
      onClose();
    },
    [onClose],
  );
  // Dismissed (Esc, Cancel, a click outside, Ctrl+K again): focus goes back where it was (the field you were typing
  // in, the search button), not to the top of the page.
  const restoreFocus = useCallback(
    (e: Event) => {
      e.preventDefault();
      const el = takeReturn();
      const act = pendingAction.current;
      pendingAction.current = null;
      if (leaving.current) {
        leaving.current = false;
        return;
      }
      returnFocus(el);
      if (act) currentOpenResult()?.run(act);
    },
    [takeReturn],
  );

  return (
    <>
      <DialogPrimitive.Root open={session.open} onOpenChange={(o) => !o && onClose()}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay data-slot="search-palette-overlay" className="fixed inset-0 z-50 bg-overlay backdrop-blur-[2px] motion-safe:duration-150 motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0" />
          <DialogPrimitive.Content
            data-slot="search-palette"
            onCloseAutoFocus={restoreFocus}
            onEscapeKeyDown={(e) => {
              // An input method putting a word together takes its own Esc.
              if (e.isComposing || clearTyped.current?.(e)) e.preventDefault();
            }}
            className={cn(
              "fixed inset-0 z-50 flex h-dvh w-full flex-col overflow-hidden bg-popover text-popover-foreground outline-none",
              "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
              "md:inset-auto md:top-[58px] md:left-1/2 md:h-auto md:max-h-[min(784px,calc(100dvh-116px))] md:w-[760px] md:max-w-[calc(100vw-2rem)] md:-translate-x-1/2 md:rounded-[18px] md:border md:pt-0 md:pb-0 md:shadow-heavy",
              "motion-safe:duration-150 motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0 md:motion-safe:data-open:zoom-in-98",
            )}
          >
            <DialogPrimitive.Title className="sr-only">Search Fuobe</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Find a studio, a tool, an app, a camera motion, an effect, a model, a setting or a recent creation, or browse every studio.
            </DialogPrimitive.Description>
            <PaletteBody key={session.id} initialQuery={session.query ?? ""} initialGroup={session.group} initialScope={session.scope} onPick={pick} onOpenRecent={openRecent} onRunAction={runAction} onClose={onClose} clearRef={clearTyped} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {viewing && (
        <Suspense fallback={null}>
          <Viewer generation={viewing} index={0} onClose={() => setViewing(null)} />
        </Suspense>
      )}
    </>
  );
}

/** Turns this browser's job-done notifications on (asking the browser first) or off, and says how it went. */
function toggleNotifications({ enabled, permission, setEnabled }: ReturnType<typeof useNotificationPrefs>, owner: boolean) {
  if (permission === "unsupported") {
    const words = noNotificationsWords(owner);
    toast(words.title, { description: words.body });
    return;
  }
  void setEnabled(!enabled).then((on) => {
    if (enabled) toast("Notifications are off", { description: "Turn them on again any time in Settings → Preferences." });
    else if (on) toast.success("Notifications are on", { description: "Fuobe lets you know when a job is done." });
    else toast("Notifications are blocked in this browser", { description: "Allow them in the site settings, then try again." });
  });
}

/** How many runs "Jump back in" shows, and how many recent studios. */
const JUMP_BACK = 4;
const RECENT_STUDIOS = 4;

/** "Jump back in": runs still going first (one row per job), then finished ones, JUMP_BACK at most. */
export function jumpBackIn<T extends Pick<Generation, "id" | "batchId" | "status">>(running: readonly T[], done: readonly T[], max = JUMP_BACK): { g: T; running: boolean }[] {
  const jobs = new Set<string>();
  const out: { g: T; running: boolean }[] = [];
  for (const g of running) {
    if (!isActive(g) || jobs.has(jobKey(g))) continue;
    jobs.add(jobKey(g));
    out.push({ g, running: true });
  }
  const ids = new Set(running.map((g) => g.id));
  for (const g of done) if (!ids.has(g.id)) out.push({ g, running: false });
  return out.slice(0, max);
}

/** The studios, tools and hubs this browser opened last, newest first, that this viewer may see; not the page it is on (`here`). */
export function recentStudios(opened: readonly string[] | null, kind: ViewerKind | undefined, max = RECENT_STUDIOS, here?: string): NavEntry[] {
  return newestFirst(opened ?? [])
    .filter((id) => id !== here)
    .map(entry)
    .filter((e): e is NavEntry => !!e && visibleTo(e, kind))
    .slice(0, max);
}

type Group = LauncherGroupId | "all";

/**
 * Keeps aria-activedescendant on the field and the list on the row that is selected. The selection is ours (each query
 * starts on its best match), and cmdk only updates the id it announces on its own arrow-key moves.
 */
function useActiveDescendant(input: React.RefObject<HTMLInputElement | null>, list: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const sync = () => {
      const id = root.querySelector("[cmdk-item][data-selected=true]")?.id;
      for (const el of [input.current, root]) {
        if (!el) continue;
        if (id) {
          if (el.getAttribute("aria-activedescendant") !== id) el.setAttribute("aria-activedescendant", id);
        }
        else el.removeAttribute("aria-activedescendant");
      }
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-selected"] });
    return () => mo.disconnect();
  }, [input, list]);
}

/**
 * The row the list starts on. cmdk keeps no selection once the rows change (the filtering is ours): each new query
 * starts on its best match, so Enter opens it; with nothing typed, on the first studio. The arrows move from there.
 */
export function startValue(
  searching: boolean,
  result: SearchResult,
  recents: Pick<Generation, "id">[],
  tiles: Pick<NavEntry, "id">[],
  studios: Pick<NavEntry, "id">[] = [],
): string {
  const tile = tiles[0] ? `tile:${tiles[0].id}` : "";
  if (!searching) return studios[0] ? `recent-studio:${studios[0].id}` : tile;
  const first = result.best[0] ?? result.also[0] ?? result.groups[0]?.hits[0];
  return first?.key ?? (recents[0] ? `recent:${recents[0].id}` : tile);
}

/** What the palette lists and searches; mounted afresh on each open. */
export function PaletteBody({
  initialQuery,
  initialGroup,
  initialScope,
  onPick,
  onOpenRecent,
  onRunAction,
  onClose,
  clearRef,
}: {
  initialQuery: string;
  initialGroup?: LauncherGroupId;
  /** Search only these pages (an area's), until its chip is removed. */
  initialScope?: PaletteScope;
  /** `newTab`: chosen with Ctrl+Enter (⌘Enter on a Mac). */
  onPick: (href: string, id?: string, newTab?: boolean) => void;
  onOpenRecent: (g: Generation) => void;
  /** Runs an action of the result open in the viewer. */
  onRunAction?: (id: OutputActionId) => void;
  onClose: () => void;
  /** Set here: clears what was typed on Esc, and says whether it did (the palette then stays open). */
  clearRef?: React.RefObject<((e: KeyboardEvent) => boolean) | null>;
}) {
  const [q, setQ] = useState(initialQuery);
  const [group, setGroup] = useState<Group>(initialGroup ?? "all");
  const [scope, setScope] = useState(initialScope);
  const dq = useDebounced(q.trim(), 200);
  const kind = useViewerKind();
  // The owner is signed in where a password signs them in: Sign out is theirs to find too (an account's always).
  // Read once hydrated, as the viewer's kind is: the first render matches the server's.
  const hydrated = useHydrated();
  const viewer = useViewer().data;
  const passwordSet = hydrated && !!viewer?.passwordSet;
  const mode = useEngineMode();
  const access = useModelAccess();
  const index = useQuery({ queryKey: PALETTE_INDEX_KEY, queryFn: fetchPaletteIndex, staleTime: Infinity });
  const recent = useGenerations({ q: dq || undefined, limit: 5, statuses: ["succeeded"] }, { keepPrevious: true });
  // Runs still going (the tab title's list, already loaded): "Jump back in" leads with them.
  const running = useRunningGenerations();
  const opened = useRecent();
  // Skills that run by themselves: "Run <skill>…" opens its Run form.
  const skills = useSkills();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useActiveDescendant(input, list);
  // Said in the status line once the area's chip goes (Backspace in the empty field, or the chip's own X).
  const [notice, setNotice] = useState("");
  const type = (v: string) => {
    setQ(v);
    setNotice("");
  };
  const unscope = () => {
    setScope(undefined);
    setNotice("Searching everything");
    input.current?.focus();
  };
  useEffect(() => {
    if (!clearRef) return;
    clearRef.current = (e) => {
      if (paletteKey(e, { q, scope: !!scope }) !== "clear") return false;
      type("");
      input.current?.focus();
      return true;
    };
    return () => {
      clearRef.current = null;
    };
  });
  // Ctrl+Enter (⌘Enter): set as the key goes down, before the list acts on its Enter; a click clears it.
  const newTab = useRef(false);
  const go = (href: string, id?: string) => {
    const tab = newTab.current;
    newTab.current = false;
    onPick(href, id, tab);
  };

  // Nothing a viewer can't see is searched (and before the viewer is known: what a guest may see).
  // Inside an area: its pages only (no apps, models or skills), until the chip is removed.
  const scoped = useMemo(() => (scope ? scope.ids.map(entry).filter((e): e is NavEntry => !!e && visibleTo(e, kind)) : undefined), [scope, kind]);
  const nav = useMemo(() => navSearchEntries(scoped ?? entriesFor(kind, passwordSet)), [scoped, kind, passwordSet]);
  const entries = useMemo(
    () =>
      scoped ? nav : [...nav, ...skillEntries(skills.data ?? []), ...(index.data ? indexEntries(index.data, mode, access, { owner: kind === "owner" }) : [])],
    [scoped, nav, skills.data, index.data, mode, access, kind],
  );
  // Not deferred: ranking every entry takes a millisecond or two, and Enter must act on what was typed.
  const result = useMemo(() => searchNav(q, entries), [q, entries]);
  const searching = !!q.trim();
  const recentItems = (recent.data ?? []).filter((g) => g.outputs[0]);
  const tiles = useMemo(() => scoped ?? launcherEntries(kind, group === "all" ? undefined : group), [scoped, kind, group]);
  // Over every studio only: a goal's chip or an area's scope shows just its own.
  // The page it was opened on is left out: Enter on an empty palette goes somewhere new.
  const pathname = usePathname();
  const here = useMemo(() => exploredEntry(pathname, new URLSearchParams(typeof window === "undefined" ? "" : window.location.search))?.id, [pathname]);
  const studiosOpened = useMemo(() => (!scoped && group === "all" ? recentStudios(opened, kind, undefined, here) : []), [scoped, group, opened, kind, here]);
  const jump = jumpBackIn(running.data ?? [], recentItems);
  // A result open in the viewer: its actions come first ("In this result"), all that match what is typed.
  const openResult = useOpenResult();
  const actionHits = openResult && onRunAction ? resultActionHits(openResult.actions, q) : [];

  const best = searching && actionHits[0] ? `result-action:${actionHits[0].id}` : startValue(searching, result, recentItems, tiles, studiosOpened);
  const [moved, setMoved] = useState<{ q: string; group: Group; value: string } | null>(null);
  const selected = moved?.q === q && moved.group === group ? moved.value : best;

  const total = actionHits.length + result.best.length + result.also.length + result.groups.reduce((n, g) => n + g.hits.length, 0) + (searching ? recentItems.length : 0);
  const announce = useDebounced(searching ? (total ? `${total} result${total === 1 ? "" : "s"}` : "No results") : "", 300);

  const pickHit = (h: NavHit) => go(h.href, h.id);
  const pickTile = (e: NavEntry) => go(e.href, e.id);
  const groupLabel = group === "all" ? undefined : LAUNCHER_GROUPS.find((g) => g.id === group)?.label;

  return (
    <CommandPrimitive
      shouldFilter={false}
      loop
      value={selected}
      onValueChange={(value) => setMoved({ q, group, value })}
      label="Search Fuobe"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={(e) => {
        newTab.current = paletteKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing }, { q, scope: !!scope }) === "new-tab";
      }}
      onPointerDownCapture={() => {
        newTab.current = false;
      }}
    >
      <div className="flex h-[68px] shrink-0 items-center gap-3.5 border-b border-brand-text/25 pr-3.5 pl-[22px] max-md:pl-4">
        <Search aria-hidden className="size-5 shrink-0 text-brand-text" />
        {scope && (
          <button
            type="button"
            onKeyDown={keepKeys}
            onClick={unscope}
            aria-label={`Searching in ${scope.label}. Search everything instead`}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-brand-text/40 bg-brand-faint pr-1.5 pl-2.5 text-[13px] font-medium text-brand-text hover:bg-brand-faint/70 [@media(pointer:coarse)]:h-11",
              focusRing,
            )}
          >
            In {scope.label}
            <X aria-hidden className="size-3.5" />
          </button>
        )}
        <CommandPrimitive.Input
          ref={input}
          value={q}
          onValueChange={type}
          onKeyDown={(e) => {
            // Backspace in the empty field leaves the area: everything is searched again.
            if (paletteKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing }, { q, scope: !!scope }) !== "unscope") return;
            e.preventDefault();
            unscope();
          }}
          autoFocus
          placeholder="What do you want to make?"
          aria-label="Search studios, apps, motions and effects"
          className="h-11 min-w-0 flex-1 bg-transparent text-[20px] caret-brand-text outline-none placeholder:text-muted-foreground max-md:text-[17px]"
        />
        {index.isLoading && searching && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Loading the catalog" />}
        {q && (
          <button
            type="button"
            aria-label="Clear search"
            onKeyDown={keepKeys}
            onClick={() => {
              type("");
              input.current?.focus();
            }}
            className="nav-row grid size-10 shrink-0 place-items-center rounded-[10px] text-muted-foreground nav-hover:text-foreground max-md:size-11 [@media(pointer:coarse)]:size-11"
          >
            <X className="size-4" />
          </button>
        )}
        {/* Touch screens have no Esc (and a phone shows the palette full screen): a visible way out. */}
        <button
          type="button"
          onKeyDown={keepKeys}
          onClick={onClose}
          // Its name starts with the words it shows (Esc on a desktop, Cancel on a phone), for voice control.
          className={cn(
            "h-10 shrink-0 rounded-[10px] border bg-secondary px-3 max-md:h-11 [@media(pointer:coarse)]:h-11 text-[12px] font-medium text-secondary-foreground nav-hover:bg-[var(--nav-hi)] active:bg-[var(--nav-press)] max-md:border-0 max-md:bg-transparent max-md:px-2 max-md:text-[15px] max-md:text-brand-text [@media(hover:none)]:border-0 [@media(hover:none)]:bg-transparent [@media(hover:none)]:text-[15px] [@media(hover:none)]:text-brand-text",
            focusRing,
          )}
        >
          <span className="max-md:hidden [@media(hover:none)]:hidden">
            Esc<span className="sr-only"> (close search)</span>
          </span>
          <span className="md:hidden [@media(hover:none)]:inline!">
            Cancel<span className="sr-only"> search</span>
          </span>
        </button>
      </div>

      {/* The goal chips: buttons, so outside the list (a listbox holds options only). With nothing typed they head the
          studios right under them; while searching the studios come last, under their own heading. */}
      {!searching && !scoped && (
        <div className="shrink-0 px-5 pt-2.5 max-md:px-3">
          <div className="flex flex-wrap items-center gap-x-2.5 py-1 md:h-11 md:flex-nowrap md:py-0">
            <span aria-hidden className="ml-2 text-[11px] leading-[14px] font-semibold tracking-[.08em] text-brand-text uppercase">
              Every studio
            </span>
            <span className="text-[12px] text-muted-foreground">{groupLabel ? `${tiles.length} in ${groupLabel}` : studioCount()}</span>
            <TabRow role="group" aria-label="Show the studios for one goal" follow className="mt-1 w-[calc(100%+8px)] md:mt-0 md:ml-auto md:w-auto md:overflow-visible">
              {(["all", ...LAUNCHER_GROUPS.map((g) => g.id)] as Group[]).map((id) => {
                const g = LAUNCHER_GROUPS.find((x) => x.id === id);
                const on = group === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={on}
                    aria-label={g ? g.label : "All studios"}
                    onKeyDown={keepKeys}
                    onClick={() => setGroup(id)}
                    className={TAB_PILL}
                    {...onAttr(on)}
                  >
                    {g ? g.chip : "All"}
                  </button>
                );
              })}
            </TabRow>
          </div>
        </div>
      )}

      <CommandPrimitive.List ref={list} className={cn("min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pb-3 outline-none max-md:px-3", searching ? "pt-3.5" : "pt-1")}>
        {actionHits.length > 0 && openResult && onRunAction && (
          <CommandPrimitive.Group
            heading={searching ? "In this result" : `In this result · ${openResult.actions.length} actions`}
            className={cn("mb-3 border-b pb-3", !searching && "pt-2", sectionHeading)}
          >
            <div className="grid grid-cols-1 gap-x-2 gap-y-1 sm:grid-cols-2">
              {actionHits.map((a) => (
                <ResultActionRow key={a.id} action={a} onRun={onRunAction} />
              ))}
            </div>
          </CommandPrimitive.Group>
        )}
        {searching && (
          <>
            {total === 0 && (
              <p className="py-8 text-center text-[13px] text-muted-foreground">
                {index.isLoading ? "Looking through apps, motions and models…" : `Nothing matches “${q.trim()}”. Try a shorter word, or pick a studio below.`}
              </p>
            )}
            {result.best.length > 0 && (
              <CommandPrimitive.Group heading="Best matches" className={cn("mb-4", sectionHeading)}>
                <div className="flex flex-col gap-1">
                  {result.best.map((h) => (
                    <BestRow key={h.key} hit={h} onPick={pickHit} />
                  ))}
                </div>
              </CommandPrimitive.Group>
            )}
            {result.also.length > 0 && (
              <CommandPrimitive.Group heading="Also try" className={cn("mb-4", sectionHeading)}>
                <div className="grid grid-cols-1 gap-x-2 gap-y-1 sm:grid-cols-2">
                  {result.also.map((h) => (
                    <AlsoTile key={h.key} hit={h} onPick={pickHit} />
                  ))}
                </div>
              </CommandPrimitive.Group>
            )}
            {result.groups.map((g) => (
              <CommandPrimitive.Group key={g.kind} heading={g.label} className={cn("mb-4", sectionHeading)}>
                <div className="flex flex-col gap-1">
                  {g.hits.map((h) => (
                    <HitRow key={h.key} hit={h} onPick={pickHit} bare={g.kind.startsWith("in-")} />
                  ))}
                </div>
              </CommandPrimitive.Group>
            ))}
            {recentItems.length > 0 && (
              <CommandPrimitive.Group heading={KIND_LABELS.recent} className={cn("mb-4", sectionHeading)}>
                <div className="grid grid-cols-1 gap-x-2 gap-y-1 sm:grid-cols-2">
                  {recentItems.map((g) => (
                    <RecentRow key={g.id} g={g} onOpen={onOpenRecent} />
                  ))}
                </div>
              </CommandPrimitive.Group>
            )}
          </>
        )}
        {!searching && studiosOpened.length > 0 && (
          <CommandPrimitive.Group heading="Recent studios" className={cn("mb-2 border-b pt-2 pb-2", sectionHeading)}>
            <div className="grid grid-cols-2 gap-x-2 min-[420px]:grid-cols-3 md:grid-cols-4">
              {studiosOpened.map((e) => (
                <StudioTile key={e.id} e={e} onPick={pickTile} prefix="recent-studio" />
              ))}
            </div>
          </CommandPrimitive.Group>
        )}
        <CommandPrimitive.Group
          heading={scope ? `In ${scope.label} · ${tiles.length}` : groupLabel ? `Every studio · ${tiles.length} in ${groupLabel}` : "Every studio"}
          className={cn(searching ? cn("border-t pt-3", sectionHeading) : scoped ? cn("pt-3", sectionHeading) : "**:[[cmdk-group-heading]]:sr-only")}
        >
          <div className="grid grid-cols-2 gap-x-2 min-[420px]:grid-cols-3 md:grid-cols-4">
            {tiles.map((e) => (
              <StudioTile key={e.id} e={e} onPick={pickTile} />
            ))}
          </div>
        </CommandPrimitive.Group>
        {!searching && jump.length > 0 && (
          <CommandPrimitive.Group heading="Jump back in" className={cn("mt-3 border-t pt-3", sectionHeading)}>
            <div className="grid grid-cols-1 gap-x-2 gap-y-1 sm:grid-cols-2">
              {jump.map(({ g, running }) => (
                <RecentRow key={g.id} g={g} running={running} onOpen={running ? (r) => go(studioHrefFor(r)) : onOpenRecent} />
              ))}
            </div>
          </CommandPrimitive.Group>
        )}
      </CommandPrimitive.List>

      <div role="status" aria-live="polite" className="sr-only">
        {notice || announce}
      </div>
      <Hints typed={!!q} />
    </CommandPrimitive>
  );
}

function Hints({ typed }: { typed: boolean }) {
  const mod = useModKey();
  const cap = "h-[22px] min-w-[22px] rounded-md border border-b-2 bg-secondary px-1.5 text-[11px] text-foreground";
  return (
    <div className="flex h-[46px] shrink-0 items-center gap-2 border-t bg-muted/40 px-5 text-[12px] whitespace-nowrap text-muted-foreground max-md:hidden [@media(hover:none)]:hidden">
      <span className="flex items-center gap-1">
        <Kbd className={cap}>↑</Kbd>
        <Kbd className={cap}>↓</Kbd>
        <span className="ml-1">to move</span>
      </span>
      <span aria-hidden>·</span>
      <span className="flex items-center gap-2">
        <Kbd className={cap}>Enter</Kbd> to open
      </span>
      <span aria-hidden>·</span>
      <span className="flex items-center gap-2">
        <Kbd className={cap}>{mod === "⌘" ? "⌘Enter" : "Ctrl+Enter"}</Kbd> new tab
      </span>
      <span aria-hidden>·</span>
      <span className="flex items-center gap-2">
        <Kbd className={cap}>Esc</Kbd> {typed ? "to clear" : "to close"}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        From anywhere: <Kbd className={cap}>/</Kbd> or <Kbd className={cap}>{mod === "⌘" ? "⌘K" : "Ctrl+K"}</Kbd>
      </span>
    </div>
  );
}
