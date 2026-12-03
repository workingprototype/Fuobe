"use client";

import { Heart } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { useStoredList } from "@/components/studio/stored-list";
import { CREATE_GENERATION_KEY } from "@/lib/api";
import { FAVOURITE_PRESETS, pushRecentPreset, RECENT_PRESETS, toggleFavourite } from "@/lib/preset-lists";
import { cn } from "@/lib/utils";

/** This browser's favourite presets (newest first) and a toggle, shared live across the page and tabs. */
export function useFavouritePresets(): [string[], (id: string) => void] {
  const [list, setList] = useStoredList(FAVOURITE_PRESETS);
  const toggle = useCallback((id: string) => setList((l) => toggleFavourite(l, id)), [setList]);
  return [list, toggle];
}

/**
 * Notes the preset of every run this page starts (the studio's create mutation, once accepted) as recently used. Mounted
 * once by the studio page.
 */
export function useRecordPresetRuns() {
  const qc = useQueryClient();
  const [, setRecent] = useStoredList(RECENT_PRESETS);
  useEffect(
    () =>
      qc.getMutationCache().subscribe((e) => {
        if (e.type !== "updated" || e.action.type !== "success") return;
        const key = e.mutation.options.mutationKey;
        if (key?.[0] !== CREATE_GENERATION_KEY[0]) return;
        const id = (e.mutation.state.variables as { presetId?: unknown } | undefined)?.presetId;
        if (typeof id === "string" && id) setRecent((l) => pushRecentPreset(l, id));
      }),
    [qc, setRecent],
  );
}

/** The heart that keeps a preset in Favourites. */
export function FavouriteButton({ on, name, onToggle, className }: { on: boolean; name: string; onToggle: () => void; className?: string }) {
  const label = on ? `Remove ${name} from favourites` : `Add ${name} to favourites`;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      data-fav=""
      title={on ? "In your favourites" : "Add to favourites"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11",
        on && "text-highlight hover:text-highlight",
        className,
      )}
    >
      <Heart className={cn("size-4", on && "fill-highlight")} />
    </button>
  );
}
