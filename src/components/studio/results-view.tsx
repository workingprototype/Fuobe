"use client";

import { GalleryVertical, LayoutGrid, LayoutList, type LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { DEFAULT_RESULTS_VIEW, parseResultsView, RESULTS_VIEW_KEY, RESULTS_VIEWS, type ResultsView } from "@/lib/results-view";
import { cn } from "@/lib/utils";
import { radioKeys, radioTab } from "./radio-keys";

const listeners = new Set<() => void>();
/** The pick, when this browser keeps nothing (storage turned off): it still holds while the page is open. */
let unkept: ResultsView | null = null;

/** The view this browser keeps (the usual view when it keeps none). */
export function readResultsView(): ResultsView {
  if (unkept) return unkept;
  try {
    return parseResultsView(localStorage.getItem(RESULTS_VIEW_KEY));
  } catch {
    return DEFAULT_RESULTS_VIEW;
  }
}

/** Keep a picked view in this browser, and show it in every feed on the page. */
export function keepResultsView(next: ResultsView) {
  try {
    localStorage.setItem(RESULTS_VIEW_KEY, next);
    unkept = null;
  } catch {
    unkept = next;
  }
  listeners.forEach((l) => l());
}

/** Call `onChange` when the view changes: picked in this page, or in another tab. */
export function subscribeResultsView(onChange: () => void) {
  listeners.add(onChange);
  // A pick in another tab shows here too.
  const onStorage = (e: StorageEvent) => {
    if (e.key === RESULTS_VIEW_KEY || e.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * The results view, remembered in this browser and shared by every studio (as the Library keeps its view). Results
 * come from the browser's own requests, so a feed first draws in the browser, where the kept view is read at once:
 * the first results already show in it. A render without a browser (and the page's hydration, before any results)
 * gets the usual view.
 */
export function useResultsView(): [ResultsView, (view: ResultsView) => void] {
  return [useSyncExternalStore(subscribeResultsView, readResultsView, () => DEFAULT_RESULTS_VIEW), keepResultsView];
}

const ICONS: Record<ResultsView, LucideIcon> = { grid: LayoutGrid, list: LayoutList, large: GalleryVertical };

/** Grid, List and Large, side by side: one tap picks how the results show (the arrow keys move between them). */
export function ResultsViewSwitch({ value, onChange, className }: { value: ResultsView; onChange: (view: ResultsView) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label="Show results as" onKeyDown={radioKeys} className={cn("inline-flex h-8 shrink-0 rounded-full bg-muted p-0.5 pointer-coarse:h-12", className)}>
      {RESULTS_VIEWS.map((v) => {
        const Icon = ICONS[v.id];
        const on = value === v.id;
        return (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={radioTab(on)}
            title={v.hint}
            onClick={() => onChange(v.id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon aria-hidden className="size-3.5" />
            {v.label}
          </button>
        );
      })}
    </div>
  );
}
