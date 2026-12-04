"use client";

import { LayoutGrid, LayoutList, RotateCcw, Rows3, SlidersHorizontal } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import type { ListOrder } from "@/lib/library";
import { cn } from "@/lib/utils";
import { radioKeys, radioTab } from "@/components/studio/radio-keys";

export type Layout = "square" | "masonry" | "list";

export interface ViewPrefs {
  layout: Layout;
  fit: boolean;
  /** Card width in px (grid column minimum). */
  size: number;
  splitByDate: boolean;
  stacks: boolean;
  /** Newest first (the default) or oldest first. */
  order: ListOrder;
}

const KEY = "fuobe.library.view";
/** The usual view: what a browser that never changed it shows. */
export const DEFAULTS: ViewPrefs = { layout: "masonry", fit: false, size: 220, splitByDate: true, stacks: true, order: "newest" };

/**
 * The view's choices that differ from the usual view, among the ones in effect here: a list has no previews or card
 * size, and a tab that keeps its own order (`order: false`) or never stacks (`stacks: false`) leaves those out.
 */
export function viewChanged(prefs: ViewPrefs, inEffect: { order?: boolean; stacks?: boolean } = {}): (keyof ViewPrefs)[] {
  const off = new Set<keyof ViewPrefs>();
  if (prefs.layout === "list") off.add("fit").add("size");
  if (inEffect.order === false) off.add("order");
  if (inEffect.stacks === false) off.add("stacks");
  return (Object.keys(DEFAULTS) as (keyof ViewPrefs)[]).filter((k) => !off.has(k) && prefs[k] !== DEFAULTS[k]);
}
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: ViewPrefs } | null = null;

function read(): ViewPrefs {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {}
  if (cache?.raw === raw) return cache.value;
  let value = DEFAULTS;
  try {
    value = raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<ViewPrefs>) } : DEFAULTS;
    if (value.order !== "oldest") value = { ...value, order: "newest" };
  } catch {}
  cache = { raw, value };
  return value;
}

/** Layout, Fit/Fill, card size, split by date, stacks and the order, remembered in this browser. */
export function useViewPrefs(): [ViewPrefs, (patch: Partial<ViewPrefs>) => void] {
  const prefs = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => DEFAULTS,
  );
  const set = useCallback((patch: Partial<ViewPrefs>) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch }));
    } catch {}
    listeners.forEach((l) => l());
  }, []);
  return [prefs, set];
}

const LAYOUTS: { id: Layout; label: string; icon: typeof LayoutGrid }[] = [
  { id: "square", label: "Square", icon: LayoutGrid },
  { id: "masonry", label: "Masonry", icon: Rows3 },
  { id: "list", label: "List", icon: LayoutList },
];

const ORDERS: { id: ListOrder; label: string }[] = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
];

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string; icon?: typeof LayoutGrid }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={radioKeys} className="flex rounded-full bg-muted p-0.5">
      {options.map((o, i) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          tabIndex={radioTab(value === o.id || (i === 0 && !options.some((x) => x.id === value)))}
          onClick={() => onChange(o.id)}
          className={cn(
            "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors",
            value === o.id ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.icon && <o.icon className="size-3.5" />} {o.label}
        </button>
      ))}
    </div>
  );
}

export function ViewOptions({
  prefs,
  onChange,
  noStacks,
  noOrder,
}: {
  prefs: ViewPrefs;
  onChange: (patch: Partial<ViewPrefs>) => void;
  /** Why batches aren't stacked on this tab (Trash, Uploads): the switch says so, and is off, instead of flipping for nothing. */
  noStacks?: string;
  /** Why this tab keeps its own order (Uploads): said under the choice, which is off. */
  noOrder?: string;
}) {
  // The view isn't the usual one: the button says how many choices differ, and "Usual view" inside puts them back.
  const changed = viewChanged(prefs, { order: !noOrder, stacks: !noStacks }).length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 text-[13px] font-medium text-secondary-foreground transition-colors hover:bg-accent"
          aria-label={changed ? `View options, ${changed} changed` : "View options"}
        >
          <SlidersHorizontal className="size-3.5" />{" "}
          <span className="hidden whitespace-nowrap sm:inline">
            View{changed > 0 && <span className="text-muted-foreground"> · {changed} changed</span>}
          </span>
          {changed > 0 && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand-text" />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="w-[min(92vw,300px)] space-y-4">
        <div className="space-y-1.5">
          <p className="text-[12px] font-medium text-muted-foreground">Order</p>
          <fieldset disabled={!!noOrder} className={cn(noOrder && "opacity-60")}>
            <Segmented label="Order" value={noOrder ? "newest" : prefs.order} options={ORDERS} onChange={(order) => onChange({ order })} />
          </fieldset>
          {noOrder && <p className="text-[12px] text-muted-foreground">{noOrder}</p>}
        </div>
        <div className="space-y-1.5">
          <p className="text-[12px] font-medium text-muted-foreground">Layout</p>
          <Segmented label="Layout" value={prefs.layout} options={LAYOUTS} onChange={(layout) => onChange({ layout })} />
        </div>
        {prefs.layout !== "list" && (
          <>
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium text-muted-foreground">Previews</p>
              <Segmented
                label="Previews"
                value={prefs.fit ? "fit" : "fill"}
                options={[
                  { id: "fill", label: "Fill" },
                  { id: "fit", label: "Fit" },
                ]}
                onChange={(v) => onChange({ fit: v === "fit" })}
              />
            </div>
            <label className="block space-y-1.5">
              <span className="flex justify-between text-[12px] font-medium text-muted-foreground">
                Card size <span className="font-mono">{prefs.size}px</span>
              </span>
              <input
                type="range"
                min={120}
                max={380}
                step={10}
                value={prefs.size}
                onChange={(e) => onChange({ size: Number(e.target.value) })}
                className="w-full accent-primary"
              />
            </label>
          </>
        )}
        <label className="flex items-center justify-between gap-3 text-[13px]">
          Split by date
          <Switch checked={prefs.splitByDate} onCheckedChange={(splitByDate) => onChange({ splitByDate })} />
        </label>
        <label className={cn("flex items-center justify-between gap-3 text-[13px]", noStacks && "cursor-not-allowed")}>
          <span className={cn(noStacks && "text-muted-foreground")}>
            Stack batches
            <span className="block text-[12px] text-muted-foreground">{noStacks ?? "Storyboards, films and takes as one card"}</span>
          </span>
          <Switch checked={!noStacks && prefs.stacks} disabled={!!noStacks} onCheckedChange={(stacks) => onChange({ stacks })} />
        </label>
        {changed > 0 && (
          <button
            type="button"
            onClick={(e) => {
              // The button goes once the view is the usual one: focus moves to the first choice.
              const box = e.currentTarget.closest<HTMLElement>('[data-slot="popover-content"]');
              onChange({ ...DEFAULTS });
              requestAnimationFrame(() => box?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]:not(:disabled)')?.focus());
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RotateCcw className="size-3.5" /> Usual view
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
