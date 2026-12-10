"use client";

import { ChevronLeft, ChevronRight, Columns2, Copy, Layers, MoreHorizontal, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { ActionSet, type ActionItem } from "@/components/ui/action-set";
import { readOpen, writeOpen } from "@/components/ui/disclosure";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { OPERATION_LABELS, type Generation, type OutputFile } from "@/lib/catalog/types";
import { formatCost, timeAgo } from "@/lib/format";
import { isPlainClick } from "@/lib/use-tapped-tab";
import { PRESETS as GRADE_PRESETS } from "@/lib/grade";
import { trashDaysLeft, userTitle } from "@/lib/library";
import { editOnlyFormat, isLayered, layerInfo, OUTPUT_ACTION_GROUPS, outputActions, viewerPrimary, type OutputAction, type OutputActionId } from "@/lib/output-actions";
import { useEngineMode, useIsAccount, useIsOwner, useLikelyVisitor, usePlaceName, useStatus } from "@/lib/api";
import { knownPlace } from "@/lib/place-name";
import { placeholdersOn } from "@/lib/demo-mode";
import { cn } from "@/lib/utils";
import { arrowPan } from "@/lib/zoom";
import { reducedMotion } from "@/lib/ui-motion";
import { swipeAxis, swipeFollow, swipeOutcome, VIDEO_CONTROLS_PX } from "@/lib/swipe";
import { copyWithToast, useCanCopyImage } from "@/lib/clipboard";
import { compareSource } from "@/lib/compare-source";
import { CompareSlider } from "./compare-slider";
import { MadeNote } from "./made-note";
import { shownSettings } from "@/lib/catalog/made";
import { ACTION_ICONS, downloadUrl, SaveElementForm, useActionRunner } from "./result-actions";
import { OwnSetupChip, OwnSetupMark } from "@/components/own-setup";
import { LayersStack, ModelViewer, TextReader, VideoFileCard, ZoomImage, type ZoomApi } from "./result-media";
import { ViewerVideo, type VideoApi } from "./viewer-video";
import { ReviewSelect } from "@/components/library/review";
import { PlaceholderChip } from "@/components/demo-mode";
import { NextSteps } from "@/components/nav/next-steps";
import { AiTag, useAiTag } from "./ai-tag";
import { showOpenResult } from "@/lib/open-result";


/** One line of the details; `center` lines the label up with a control (the Review picker) instead of a text value's first line. */
function Row({ label, value, mono, center }: { label: string; value?: React.ReactNode; mono?: boolean; center?: boolean }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <div className={cn("flex justify-between gap-4 py-1.5 text-[13px]", center && "items-center")}>
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("min-w-0 text-right break-words", mono && "font-mono")}>{value}</span>
    </div>
  );
}

/**
 * Keys the viewer leaves alone: typing, browser shortcuts (⌘F, ⌘D…), held-down repeats (a held arrow still pans a
 * zoomed picture), a focused player, and keys meant for a picker or menu (the Review picker and ⋯ menus jump to the
 * item you type, R for Rejected, without preventDefault, so R would also Reuse and close the viewer).
 */
function ignoreKey(e: KeyboardEvent, repeats = false): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || (e.repeat && !repeats) || e.defaultPrevented) return true;
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t.isContentEditable || t.closest("input,textarea,select,[contenteditable],[role=combobox],[role=listbox],[role=menu]")) return true;
  // Arrows and space seek / play in a focused <video> or <audio>.
  return !!t.closest("video,audio,model-viewer") && (e.key.startsWith("Arrow") || e.key === " ");
}

/** A text field of an output's meta (a stem's name, a transcript's language), capitalised. */
function metaText(o: OutputFile | undefined, key: string): string | undefined {
  const v = o?.meta?.[key];
  return typeof v === "string" && v ? v[0].toUpperCase() + v.slice(1) : undefined;
}

/** The result's name, with the words sent to the model and Copy prompt. */
function DetailsTitle({ g }: { g: Generation }) {
  const title = userTitle(g);
  const aiTag = useAiTag();
  if (g.feature === "upload") return <p className="font-heading text-[20px] leading-snug break-words">{title}</p>;
  return (
    <div>
      <p className="font-heading text-[20px] leading-snug">{title}</p>
      {aiTag && <AiTag tone="surface" className="mt-1" />}
      {g.prompt && g.prompt !== title && <p className="mt-1 line-clamp-6 text-[12px] leading-relaxed break-words text-muted-foreground">{g.modelId === "local-motion" ? "Words" : "Sent to the model"}: {g.prompt}</p>}
      {g.prompt && (
        <button
          onClick={() => void copyWithToast(g.prompt ?? "", "Prompt copied")}
          className="mt-1 inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
        >
          <Copy className="size-3" /> Copy prompt
        </button>
      )}
    </div>
  );
}

/** What made it (model, mode, size, seed…) and its Review status. */
function Details({ g, index }: { g: Generation; index: number }) {
  const p = g.request.params ?? {};
  const made = shownSettings(g);
  // A run on this studio's GPUs says their place name ("Made on: Our GPUs").
  const site = (usePlaceName() ?? knownPlace()).label;
  // A run on a linked Fuobe says that Fuobe's name.
  const linkedName = useStatus().data?.remote?.placeName ?? "A linked Fuobe";
  const heading = <p className="text-[12px] font-medium text-muted-foreground">Details</p>;
  if (g.feature === "upload") {
    return (
      <div className="space-y-1.5">
        {heading}
        <div className="divide-y rounded-lg border px-3">
          <Row label="Source" value="Your upload" />
          <Row label="Type" value={g.outputs[index]?.contentType} />
          <Row label="Added" value={timeAgo(g.createdAt)} />
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        {heading}
        <div className="divide-y rounded-lg border px-3">
          <Row label="Model" value={g.modelName ?? g.modelId} />
          <Row label="Made on" value={g.provider === "mock" ? "Placeholder" : g.provider === "local" ? "In your browser" : g.provider === "remote" ? linkedName : g.place === "pool" ? site : g.engine === "open" ? "Your GPU" : "Cloud"} />
          {/* Asked for by a linked app: its address (an app linked with a code has only its name). */}
          <Row label="Made from" value={g.origin ? (g.origin.address ?? g.origin.name) : undefined} />
          <Row label="Mode" value={OPERATION_LABELS[g.op]} />
          <Row label={g.modelId.startsWith("fuobe-soul") ? "Look" : "Preset"} value={g.presetName} />
          <Row label="Finish" value={finishText(g.outputs[index])} />
          <Row label="Step" value={g.request.step?.label} />
          {isLayered(g) && <Row label="Layer" value={`${layerInfo(g.outputs[index], index).name} · ${index + 1} of ${g.outputs.length}`} />}
          <Row label="Stem" value={metaText(g.outputs[index], "stem")} />
          <Row label="Language" value={metaText(g.outputs[index], "language") ?? p.targetLanguage} />
          {/* What it was made at; where that differs from what it asked, the line under the details says so. */}
          <Row label="Aspect ratio" value={made.aspectRatio ?? g.aspectRatio} />
          <Row label="Quality" value={made.resolution} />
          <Row label="Duration" value={made.duration ? `${made.duration}s` : undefined} />
          <Row
            label="Seed"
            mono
            value={
              typeof made.seed === "number" && made.seed >= 0 ? (
                <button
                  type="button"
                  onClick={() => void copyWithToast(String(made.seed), "Seed copied")}
                  title="Copy seed"
                  aria-label={`Seed ${made.seed}, copy`}
                  className="-my-1 inline-flex items-center gap-1 rounded px-1 py-1 font-mono hover:bg-accent [@media(pointer:coarse)]:min-h-11"
                >
                  {made.seed} <Copy className="size-3 text-muted-foreground" aria-hidden />
                </button>
              ) : (
                made.seed
              )
            }
          />
          <Row label="Cost" value={g.costUsd != null ? formatCost(g.costUsd) : undefined} mono />
          <Row label="Made" value={timeAgo(g.createdAt)} />
          {g.deletedAt && <Row label="In Trash" value={`${trashDaysLeft(g.deletedAt)} days left`} />}
          {!g.deletedAt && <Row label="Review" center value={<ReviewSelect g={g} />} />}
        </div>
      </div>
      <MadeNote g={g} />
      {g.request.negativePrompt && <p className="text-[12px] text-muted-foreground">Negative: {g.request.negativePrompt}</p>}
    </div>
  );
}

/** A Fuobe Soul result's post steps: the grade preset and the overlay, applied in the browser (or still to come). */
function finishText(o: OutputFile | undefined): string | undefined {
  const m = o?.meta;
  if (!m || (!m.grade && !m.overlay)) return undefined;
  const grade = typeof m.grade === "string" ? (GRADE_PRESETS.find((p) => p.id === m.grade)?.name ?? m.grade) : undefined;
  const overlay = m.overlay === "date-stamp" ? "date stamp" : m.overlay === "cctv" ? "CCTV caption" : m.overlay === "photo-booth" ? "photo-booth print" : undefined;
  const what = [grade && `${grade} grade`, overlay].filter(Boolean).join(" + ");
  return m.finished ? what : `${what} (applied when it opens in a studio)`;
}

function LayerList({ g, index, all, onPick, onAll }: { g: Generation; index: number; all: boolean; onPick: (i: number) => void; onAll: () => void }) {
  const layers = g.outputs.map((o, i) => ({ o, i, ...layerInfo(o, i) })).sort((a, b) => b.z - a.z);
  const item = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-accent";
  return (
    <div className="space-y-1">
      <p className="px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Layers</p>
      <button onClick={onAll} className={cn(item, all && "bg-brand-faint text-brand-text")}>
        <Layers className="size-4" /> All layers
      </button>
      {layers.map((l) => (
        <button key={l.o.url} onClick={() => onPick(l.i)} className={cn(item, !all && index === l.i && "bg-brand-faint text-brand-text")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={l.o.url} alt="" className="checkerboard size-8 shrink-0 rounded object-contain" />
          <span className="min-w-0 truncate">{l.name}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Two columns of actions, each icon then its name from the left edge, so the icons line up down each column whether a
 * name takes one line or (rarely, in a narrow panel) two. Under a finger each target reaches halfway across the gaps.
 */
const ACTION_GRID =
  "@container/actions grid grid-cols-2 gap-2 [--touch-x:4px] [--touch-y:4px] [&>*]:h-auto [&>*]:min-h-8 [&>*]:py-1 [&>*]:justify-start [&>*]:whitespace-normal [&_[data-label]]:line-clamp-2 [&_[data-label]]:whitespace-normal [&_[data-label]]:text-left [&_[data-label]]:leading-tight";

/** Whether the viewer's "All N actions" list is open: remembered, so it stays as it was while browsing. */
export const ALL_ACTIONS_ID = "viewer.actions";

/** The viewer's keys, shown beside their actions in the list. */
export const VIEWER_SHORTCUTS: Partial<Record<OutputActionId, string>> = {
  favorite: "F",
  pin: "P",
  compare: "C",
  download: "D",
  reuse: "R",
  "run-again": "V",
  "copy-image": "⇧C",
};

export function Viewer({
  generation: g,
  index,
  onClose,
  onPrev,
  onNext,
  onReuse,
  onIndex,
  onRunAgain,
  position,
}: {
  generation: Generation;
  index: number;
  /** Closed: asked here (no argument: Close, Escape, a click outside, deleted), an action took the person to another page
   * ("leave": a hand-off link, Use this frame, Reuse), or the dialog went without being asked ("hidden": its page was
   * hidden by a navigation, or its owner stopped showing it). */
  onClose: (how?: "leave" | "hidden") => void;
  onPrev?: () => void;
  onNext?: () => void;
  onReuse?: (g: Generation) => void;
  /** Switch between the outputs of this generation (layers). */
  onIndex?: (index: number) => void;
  /** Run the same request again (a studio feed's Run again). */
  onRunAgain?: (g: Generation) => boolean | void;
  /** Where this result sits in the list it was opened from ("3 / 12"), counted from 1. */
  position?: { at: number; of: number };
}) {
  const o = g.outputs[index] ?? g.outputs[0];
  const layered = isLayered(g);
  // A changed copy of the picture or clip it was given (an edit, an upscale, a restore…) can be compared with it.
  const from = layered || editOnlyFormat(g, o) ? undefined : compareSource(g, o);
  const source = o.kind === "image" ? from?.url : undefined;
  const sourceVideo = o.kind === "video" ? from : undefined;
  const canCompare = !!(source || sourceVideo);
  const zoomApi = useRef<ZoomApi | null>(null);
  const videoApi = useRef<VideoApi | null>(null);
  // A zoomed-in picture pans on a drag (and the arrow keys): swipe to browse stands down.
  const [zoomedNow, setZoomedNow] = useState(false);
  const zoomed = useRef(false);
  const onZoomed = useCallback((z: boolean) => {
    zoomed.current = z;
    setZoomedNow(z);
  }, []);
  const [comparing, setComparing] = useState(false);
  // Another result (or layer) starts out of Compare: the next one may have nothing to compare with.
  const view = `${g.id}:${index}`;
  const [seenView, setSeenView] = useState(view);
  if (seenView !== view) {
    setSeenView(view);
    setComparing(false);
  }
  const [allLayers, setAllLayers] = useState(layered);
  const [drawer, setDrawer] = useState(false);
  // Save as element's form, opened from the side panel's list or the phone's sheet.
  const [saving, setSaving] = useState<"panel" | "sheet" | null>(null);
  // The form opens beside the row it was chosen from (the list can be taller than the panel).
  const lists = useRef<Partial<Record<"panel" | "sheet", HTMLDivElement | null>>>({});
  const saveAnchor = useRef<{ getBoundingClientRect: () => DOMRect; contextElement?: Element } | null>(null);
  const openSave = (where: "panel" | "sheet") => {
    const box = lists.current[where];
    // From the search palette the row can sit in the folded All actions list, with no box: then beside the list.
    const found = box?.querySelector<HTMLElement>(`[data-action="save-character"]`);
    const row = found && found.getClientRects().length > 0 ? found : box;
    saveAnchor.current = row ? { getBoundingClientRect: () => row.getBoundingClientRect(), contextElement: row } : null;
    setSaving(where);
  };
  // A video this browser can't decode (HEVC or 10-bit H.264 on some systems): shown as a file to download instead.
  const [failedVideo, setFailedVideo] = useState<string | null>(null);
  // Closing plays the dialog's exit first; the owner hears onClose once it has gone (Radix calls onCloseAutoFocus then).
  const [open, setOpen] = useState(true);
  // Radix also calls onCloseAutoFocus when the dialog unmounts unasked (its page hidden by a navigation): only a close
  // asked for here is told as one.
  const how = useRef<"asked" | "leave" | null>(null);
  const dismiss = () => {
    how.current = "asked";
    setOpen(false);
  };
  /** The page a leave started on: a hand-off to the page already on screen (a studio's own feed) gives focus back there. */
  const leftFrom = useRef<string | null>(null);
  /** An action took the person to another page: the owner is told at once (it may stay open behind, on a kept page). */
  const leave = () => {
    how.current = "leave";
    leftFrom.current = window.location.pathname;
    onClose("leave");
  };
  // Where focus goes back to when it closes: what opened it (read before the dialog takes focus), else this result's
  // Open button in the feed.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && at !== document.body) opener.current = at;
  }, []);
  const giveFocusBack = () => {
    const back =
      (opener.current?.isConnected ? opener.current : null) ??
      document.querySelector<HTMLElement>(`[data-gen-id="${CSS.escape(g.id)}"] button[aria-label^="Open"]`);
    back?.focus({ preventScroll: true });
  };
  const router = useRouter();
  const run = useActionRunner({ onReuse: onReuse && ((x) => (onReuse(x), leave())), onCompare: () => setComparing((v) => !v), onDeleted: () => onClose(), onRunAgain });
  const engineMode = useEngineMode();
  const visitor = useLikelyVisitor();
  const placeholders = placeholdersOn(useStatus().data?.demoMode);
  const account = useIsAccount();
  const owner = useIsOwner();
  const copyImage = useCanCopyImage();
  const runAgain = !!onRunAgain;
  const list = useMemo(
    () => outputActions(g, index, { reuse: !!onReuse, compare: canCompare, inViewer: true, engineMode, visitor, placeholders, account, copyImage, runAgain }),
    [g, index, onReuse, canCompare, engineMode, visitor, placeholders, account, copyImage, runAgain],
  );

  // Read the latest values from the key handler without re-subscribing on every render.
  const latest = useRef({ list, run, g, index, onPrev, onNext, canCompare });
  useEffect(() => {
    latest.current = { list, run, g, index, onPrev, onNext, canCompare };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const pan = zoomed.current && zoomApi.current ? arrowPan(e.key, e.shiftKey) : null;
      if (ignoreKey(e, !!pan)) return;
      const { list, run, g, index, onPrev, onNext, canCompare } = latest.current;
      const act = (id: OutputAction["id"]) => {
        const a = list.find((x) => x.id === id);
        if (!a) return false;
        if (a.href && a.download !== undefined) downloadUrl(a.href, a.download);
        else run(a, g, index);
        return true;
      };
      const k = e.key.toLowerCase();
      if (pan) zoomApi.current?.pan(pan[0], pan[1]);
      else if (e.key === "ArrowLeft" && onPrev) onPrev();
      else if (e.key === "ArrowRight" && onNext) onNext();
      else if (k === "f") act("favorite");
      else if (k === "p") act("pin");
      else if (k === "c" && e.shiftKey) {
        if (!act("copy-image")) return;
      } else if (k === "c" && canCompare) setComparing((v) => !v);
      else if (k === "d") act("download");
      else if (k === "r") act("reuse");
      else if (k === "v") act("run-again");
      else if (k === "a") toggleAllActions();
      else if (k === "z" && zoomApi.current) zoomApi.current.toggle();
      else if ((e.key === "," || e.key === ".") && videoApi.current) videoApi.current.step(e.key === "," ? -1 : 1);
      else if ((e.key === "<" || e.key === ">") && videoApi.current) videoApi.current.speed(e.key === "<" ? -1 : 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // One finger on a touch screen (lib/swipe.ts): sideways the picture follows it and browses, a quick swipe down closes.
  // A zoomed picture pans instead; Compare's slider, a 3D model, a player's controls and the buttons keep their drags.
  const slide = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number; t: number; axis: "x" | "y" | null } | null>(null);
  const setSlide = (dx: number, ease: boolean) => {
    const el = slide.current;
    if (!el) return;
    el.style.transition = ease && !dx && el.style.transform && !reducedMotion() ? "transform 150ms ease-out" : "";
    el.style.transform = dx ? `translateX(${dx}px)` : "";
  };
  const endSwipe = (ease: boolean) => {
    swipe.current = null;
    setSlide(0, ease);
  };
  const swipeStarts = (e: React.PointerEvent<HTMLElement>): boolean => {
    const t = e.target as Element;
    // Not from a menu or popover opened from here (React passes its events up through the portal).
    if (comparing || !e.currentTarget.contains(t)) return false;
    if (t.closest("button,a,input,select,textarea,[role=slider],audio,model-viewer,canvas")) return false;
    const video = t.closest("video");
    return !video || e.clientY < video.getBoundingClientRect().bottom - VIDEO_CONTROLS_PX;
  };
  const onSwipeStart = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === "mouse") return;
    // A second finger: a pinch, not a swipe.
    if (swipe.current) return endSwipe(true);
    if (!e.isPrimary || zoomed.current || !swipeStarts(e)) return;
    swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), axis: null };
  };
  const onSwipeMove = (e: React.PointerEvent<HTMLElement>) => {
    const s = swipe.current;
    if (!s || e.pointerId !== s.id) return;
    if (zoomed.current) return endSwipe(false);
    const dx = e.clientX - s.x;
    s.axis ??= swipeAxis(dx, e.clientY - s.y);
    // Under reduced motion the picture stays put until the swipe lands.
    if (s.axis === "x" && !reducedMotion()) setSlide(swipeFollow(dx, !!onPrev, !!onNext), false);
  };
  const onSwipeEnd = (e: React.PointerEvent<HTMLElement>) => {
    const s = swipe.current;
    if (!s || e.pointerId !== s.id) return;
    swipe.current = null;
    const to = swipeOutcome({ dx: e.clientX - s.x, dy: e.clientY - s.y, ms: Date.now() - s.t, zoomed: zoomed.current, hasPrev: !!onPrev, hasNext: !!onNext });
    if (to === "next" || to === "prev") {
      setSlide(0, false);
      (to === "next" ? onNext : onPrev)?.();
      return;
    }
    setSlide(0, true);
    if (to === "close") dismiss();
  };
  const onSwipeCancel = (e: React.PointerEvent<HTMLElement>) => {
    if (swipe.current?.id === e.pointerId) endSwipe(true);
  };

  const primary = list.find((a) => a.placement === "primary");
  const bar = list.filter((a) => a.placement === "bar");
  // The phone's bottom row keeps its few icons; Run again goes in the sheet there.
  const phoneBar = bar.filter((a) => a.id !== "run-again");
  // The first actions by what this is (Animate, Edit, Upscale for a picture…); Download and Favorite are icons at the top.
  const primaryIds = viewerPrimary(g, index, list);
  const lead = primaryIds.filter((id) => id !== "download" && id !== "favorite").map((id) => list.find((a) => a.id === id)!);
  const download = list.find((a) => a.id === "download");
  const favorite = list.find((a) => a.id === "favorite");
  const labelOf = (a: OutputAction) => (a.id === "favorite" ? (g.favorite ? "Favorited" : "Favorite") : a.id === "save-character" ? "Save as element" : a.label);

  const actionButton = (a: OutputAction, opts: { variant?: "default" | "secondary" | "ghost"; className?: string; onDone?: () => void } = {}) => {
    const Icon = ACTION_ICONS[a.id];
    const label = labelOf(a);
    const icon = <Icon className={cn(a.id === "favorite" && g.favorite && "fill-current text-highlight")} />;
    // The label stays inside its own button (one line here, up to two in the action grid), never in the next column.
    const text = (
      <span data-label className="min-w-0 truncate" title={label}>
        {label}
      </span>
    );
    const cls = cn("min-w-0", a.destructive && "text-destructive hover:text-destructive", opts.className);
    const variant = a.destructive ? "ghost" : (opts.variant ?? "secondary");
    // An action that runs on the visitor's own setup (src/lib/own-setup.ts) says what it needs beside its name: its icon
    // in a narrow cell, the short words where the cell has room. The owner runs it as any other, so no mark.
    const setup = a.ownSetup && !owner && (
      <>
        <OwnSetupMark setup={a.ownSetup} className="@min-[34rem]/actions:hidden" />
        <OwnSetupChip setup={a.ownSetup} short="always" className="min-w-0 shrink @max-[34rem]/actions:hidden" />
      </>
    );
    if (a.href && a.download !== undefined) {
      return (
        <Button key={a.id} asChild variant={variant} size="sm" className={cls}>
          <a href={a.href} download={a.download} onClick={opts.onDone}>
            {icon} {text}
          </a>
        </Button>
      );
    }
    if (a.href) {
      return (
        <Button key={a.id} asChild variant={variant} size="sm" className={cls}>
          <Link href={a.href} prefetch={false} onClick={(e) => isPlainClick(e) && leave()}>
            {icon} {text}
            {setup}
          </Link>
        </Button>
      );
    }
    return (
      <Button
        key={a.id}
        variant={variant}
        size="sm"
        className={cls}
        aria-pressed={a.id === "favorite" ? g.favorite : a.id === "compare" ? comparing : a.id === "pin" ? !!g.pinnedAt : undefined}
        onClick={() => {
          run(a, g, index);
          opts.onDone?.();
        }}
      >
        {icon} {text}
        {setup}
      </Button>
    );
  };

  /** Every action as a row of "All N actions" (Copy prompt sits under the title, Review in the details). */
  const listItems = (where: "panel" | "sheet"): ActionItem[] =>
    list
      .filter((a) => a.id !== "copy-prompt" && a.id !== "review")
      .map((a) => ({
        id: a.id,
        label: labelOf(a),
        icon: ACTION_ICONS[a.id],
        group: a.group,
        shortcut: VIEWER_SHORTCUTS[a.id],
        destructive: a.destructive,
        aside: a.ownSetup && !owner ? <OwnSetupChip setup={a.ownSetup} short="always" className="min-w-0 shrink" /> : undefined,
        onSelect: () => {
          if (a.id === "save-character") return openSave(where);
          if (a.href && a.download !== undefined) downloadUrl(a.href, a.download);
          else if (a.href) {
            leave();
            router.push(a.href);
          } else run(a, g, index);
          if (where === "sheet") setDrawer(false);
        },
      }));

  // The search palette's "In this result": these actions, run as the rows of All N actions run them (Copy prompt too;
  // Review lives in the details). The side panel's rows on a laptop, the sheet's on a phone.
  const fromPalette = useRef<(id: OutputActionId) => void>(() => {});
  useEffect(() => {
    fromPalette.current = (id) => {
      const a = list.find((x) => x.id === id);
      if (!a) return;
      if (a.id === "copy-prompt") return run(a, g, index);
      const panel = lists.current.panel;
      const where = panel && panel.getClientRects().length > 0 ? "panel" : "sheet";
      if (a.id === "save-character" && where === "sheet") {
        setDrawer(true);
        requestAnimationFrame(() => requestAnimationFrame(() => openSave("sheet")));
        return;
      }
      listItems(where)
        .find((i) => i.id === id)
        ?.onSelect();
    };
  });
  useEffect(() => {
    const first: OutputActionId[] = viewerPrimary(g, index, list).filter((id) => id !== "download" && id !== "favorite");
    const ordered = [...first.flatMap((id) => list.filter((a) => a.id === id)), ...list.filter((a) => !first.includes(a.id))].filter((a) => a.id !== "review");
    return showOpenResult({
      title: userTitle(g),
      actions: ordered.map((a) => ({
        id: a.id,
        label: a.id === "favorite" ? (g.favorite ? "Favorited" : "Favorite") : a.id === "save-character" ? "Save as element" : a.label,
        group: a.group,
        shortcut: VIEWER_SHORTCUTS[a.id],
        destructive: a.destructive,
        icon: ACTION_ICONS[a.id],
      })),
      run: (id) => fromPalette.current(id),
    });
  }, [g, index, list]);

  const layerList = layered && (
    <LayerList
      g={g}
      index={index}
      all={allLayers}
      onAll={() => setAllLayers(true)}
      onPick={(i) => {
        setAllLayers(false);
        onIndex?.(i);
      }}
    />
  );

  /** The first actions, where it can go next, the layers, then every action one tap away. */
  const actionsBlock = (where: "panel" | "sheet") => (
    <Popover open={saving === where} onOpenChange={(v) => !v && setSaving(null)}>
      <div className="space-y-4">
        {lead.length > 0 && <div className={ACTION_GRID}>{lead.map((a, i) => actionButton(a, { variant: i === 0 ? "default" : "secondary", onDone: where === "sheet" ? () => setDrawer(false) : undefined }))}</div>}
        {/* Where this result can go next, with it attached (a layer is a part: it goes on from the Layers editor). */}
        {!layered && <NextSteps g={g} index={index} variant="list" max={5} skip={primaryIds} onNavigate={leave} />}
        {layerList}
        <div ref={(el) => void (lists.current[where] = el)}>
          <ActionSet id={ALL_ACTIONS_ID} actions={listItems(where)} primary={[]} groups={OUTPUT_ACTION_GROUPS} />
        </div>
        <PopoverAnchor virtualRef={saveAnchor} />
      </div>
      {/* Opened from a list that moves focus around: only a click outside or Esc closes it. */}
      <PopoverContent align="end" collisionPadding={12} className="w-72" onFocusOutside={(e) => e.preventDefault()}>
        <SaveElementForm g={g} o={o} onDone={() => setSaving(null)} />
      </PopoverContent>
    </Popover>
  );

  const pro = editOnlyFormat(g, o);
  const playable = o.kind === "video" && !pro && failedVideo !== o.url;
  const media =
    o.kind === "video" ? (
      pro || failedVideo === o.url ? (
        <div className="aspect-video w-[min(90%,560px)] overflow-hidden rounded-xl">
          <VideoFileCard output={o} format={pro} />
        </div>
      ) : (
        <ViewerVideo
          key={o.url}
          g={g}
          o={o}
          index={index}
          source={sourceVideo?.url}
          sourceStart={sourceVideo?.start}
          comparing={comparing && !!sourceVideo}
          onCompare={() => setComparing((v) => !v)}
          onFailed={() => setFailedVideo(o.url)}
          onLeave={leave}
          apiRef={videoApi}
        />
      )
    ) : o.kind === "audio" ? (
      <audio key={o.url} src={o.url} controls autoPlay className="w-[min(90%,560px)]" />
    ) : o.kind === "text" ? (
      <div className="size-full max-w-3xl bg-background text-foreground sm:rounded-xl">
        <TextReader output={o} />
      </div>
    ) : o.kind === "model3d" ? (
      <ModelViewer key={o.url} output={o} g={g} />
    ) : layered && allLayers ? (
      <LayersStack g={g} className="max-h-full" />
    ) : comparing && source ? (
      <CompareSlider before={source} after={o.url} alt={g.prompt ?? ""} fill />
    ) : (
      <ZoomImage key={o.url} src={o.url} alt={g.prompt ?? ""} className={cn(layered && "checkerboard")} apiRef={zoomApi} onZoomed={onZoomed} />
    );

  const shownAt = position && position.of > 1 && position.at >= 1 && position.at <= position.of ? position : null;

  const topIcon = "grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11";

  return (
    <Dialog open={open} onOpenChange={(v) => !v && dismiss()}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const h = how.current;
          // A leave was told already. Its focus belongs to the next page, unless that is this page and nothing took it.
          if (h === "leave") {
            const at = document.activeElement;
            if ((!at || at === document.body) && window.location.pathname === leftFrom.current) giveFocusBack();
            return;
          }
          if (h === "asked") onClose();
          else onClose("hidden");
          giveFocusBack();
        }}
        className="flex h-[100svh] w-screen max-w-none gap-0 overflow-hidden rounded-none p-0 sm:max-w-none md:h-[min(92vh,900px)] md:w-[min(96vw,1400px)] md:rounded-xl"
      >
        <DialogTitle className="sr-only">{userTitle(g)}</DialogTitle>
        <DialogDescription className="sr-only">
          {shownAt ? `Result ${shownAt.at} of ${shownAt.of}. ` : ""}Preview, actions and details
        </DialogDescription>
        <div className="relative flex min-w-0 flex-1 flex-col bg-media">
          {/* Swipes take one finger here (a text keeps its own scroll, a 3D model its own turning); a pinch still zooms. */}
          <div
            className={cn("relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-0 md:p-2", o.kind === "text" ? "touch-pan-y" : o.kind !== "model3d" && "touch-pinch-zoom")}
            onPointerDown={onSwipeStart}
            onPointerMove={onSwipeMove}
            onPointerUp={onSwipeEnd}
            onPointerCancel={onSwipeCancel}
          >
            <div ref={slide} className="flex size-full min-h-0 min-w-0 items-center justify-center">
              {media}
            </div>
            {/* Where it sits in the list: clear of the placeholder chip (left) and the phone's close button (right). */}
            {shownAt && o.kind !== "text" && (
              <span aria-hidden className="pointer-events-none absolute top-3 left-1/2 inline-flex h-7 -translate-x-1/2 items-center rounded-full bg-black/55 px-2.5 text-[12px] font-medium whitespace-nowrap text-white tabular-nums backdrop-blur">
                {shownAt.at} / {shownAt.of}
              </span>
            )}
            {/* A placeholder says so here too, with the ways out (clear of the phone's close button on the right). */}
            <PlaceholderChip g={g} overlay className="absolute top-3 left-3 right-16 md:right-3" />
            {source && !zoomedNow && (
              <button
                onClick={() => setComparing((v) => !v)}
                className={cn(
                  "absolute bottom-4 left-1/2 hidden h-9 -translate-x-1/2 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium backdrop-blur transition-colors md:inline-flex",
                  comparing ? "bg-white text-black" : "bg-white/15 text-white hover:bg-white/25",
                )}
              >
                <Columns2 className="size-4" /> {comparing ? "Hide original" : "Compare"}
              </button>
            )}
            {onPrev && (
              <button onClick={onPrev} aria-label="Previous" className="absolute top-1/2 left-3 hidden size-10 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white backdrop-blur hover:bg-white/20 md:grid">
                <ChevronLeft className="size-5" />
              </button>
            )}
            {onNext && (
              <button onClick={onNext} aria-label="Next" className="absolute top-1/2 right-3 hidden size-10 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white backdrop-blur hover:bg-white/20 md:grid">
                <ChevronRight className="size-5" />
              </button>
            )}
          </div>

          {/* Phones: the main actions stay at the bottom; the rest and the details are in a drawer. Under 375 px the main
              action shows its icon only (its name stays for screen readers), so the row fits a 320 px screen. */}
          <div className="flex shrink-0 items-center gap-1 border-t border-white/10 bg-media px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] min-[375px]:px-3 md:hidden">
            {onPrev ? (
              <button onClick={onPrev} aria-label="Previous" className="grid size-11 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/10">
                <ChevronLeft className="size-5" />
              </button>
            ) : (
              <span className="size-11 shrink-0" />
            )}
            <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
              {primary && actionButton(primary, { variant: "default", className: "h-11 rounded-full max-[374px]:w-11 max-[374px]:justify-center max-[374px]:px-0 max-[374px]:[&_[data-label]]:sr-only" })}
              {phoneBar.map((a) => {
                const Icon = ACTION_ICONS[a.id];
                const cls = "grid size-11 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/10";
                return a.href && a.download !== undefined ? (
                  <a key={a.id} href={a.href} download={a.download} aria-label={a.label} className={cls}>
                    <Icon className="size-5" />
                  </a>
                ) : (
                  <button key={a.id} aria-label={a.label} aria-pressed={a.id === "favorite" ? g.favorite : undefined} onClick={() => run(a, g, index)} className={cls}>
                    <Icon className={cn("size-5", a.id === "favorite" && g.favorite && "fill-current text-highlight")} />
                  </button>
                );
              })}
              <button onClick={() => setDrawer(true)} aria-label="More actions and details" className="grid size-11 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/10">
                <MoreHorizontal className="size-5" />
              </button>
            </div>
            {onNext ? (
              <button onClick={onNext} aria-label="Next" className="grid size-11 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/10">
                <ChevronRight className="size-5" />
              </button>
            ) : (
              <span className="size-11 shrink-0" />
            )}
          </div>
        </div>

        {/* Wider from xl, where the picture can spare it, so every action's name fits on one line. Title, the first
            actions, where it goes next, every action one tap away, then the details. */}
        <aside className="hidden w-80 shrink-0 flex-col border-l bg-card md:flex xl:w-[22rem]">
          <div className="flex items-center justify-end gap-0.5 px-3 pt-3">
            {download &&
              (() => {
                const Icon = ACTION_ICONS.download;
                return (
                  <a href={download.href} download={download.download} aria-label={download.label} title={`${download.label} (D)`} className={topIcon}>
                    <Icon className="size-4" />
                  </a>
                );
              })()}
            {favorite &&
              (() => {
                const Icon = ACTION_ICONS.favorite;
                return (
                  <button type="button" onClick={() => run(favorite, g, index)} aria-label="Favorite" aria-pressed={!!g.favorite} title={`${labelOf(favorite)} (F)`} className={topIcon}>
                    <Icon className={cn("size-4", g.favorite && "fill-current text-highlight")} />
                  </button>
                );
              })()}
            <button onClick={dismiss} className={topIcon} aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-4">
            <DetailsTitle g={g} />
            {actionsBlock("panel")}
            <Details g={g} index={index} />
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 border-t px-4 py-2 text-[11px] text-muted-foreground">
            {zoomedNow ? (
              <span>
                <Kbd>←</Kbd> <Kbd>↑</Kbd> <Kbd>↓</Kbd> <Kbd>→</Kbd> pan
              </span>
            ) : (
              (onPrev || onNext) && (
                <span>
                  <Kbd>←</Kbd> <Kbd>→</Kbd> browse
                </span>
              )
            )}
            {download && (
              <span>
                <Kbd>D</Kbd> download
              </span>
            )}
            {favorite && (
              <span>
                <Kbd>F</Kbd> favorite
              </span>
            )}
            <span>
              <Kbd>A</Kbd> all actions
            </span>
            {o.kind === "image" && !(layered && allLayers) && !(comparing && source) && (
              <span>
                <Kbd>Z</Kbd> zoom
              </span>
            )}
            {playable && !(comparing && sourceVideo) && (
              <span>
                <Kbd>,</Kbd> <Kbd>.</Kbd> frame · <Kbd>&lt;</Kbd> <Kbd>&gt;</Kbd> speed
              </span>
            )}
          </p>
        </aside>

        <button onClick={dismiss} className="absolute top-3 right-3 grid size-10 place-items-center rounded-full bg-black/40 text-white backdrop-blur md:hidden" aria-label="Close">
          <X className="size-5" />
        </button>

        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent side="bottom" className="max-h-[85svh] gap-0 rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))] md:hidden">
            <SheetHeader className="pb-2">
              <SheetTitle className="text-[15px]">More</SheetTitle>
              <SheetDescription className="sr-only">Every action and the details of this result</SheetDescription>
            </SheetHeader>
            <div className="space-y-4 overflow-y-auto px-4">
              {actionsBlock("sheet")}
              <DetailsTitle g={g} />
              <Details g={g} index={index} />
            </div>
          </SheetContent>
        </Sheet>
      </DialogContent>
    </Dialog>
  );
}

/** Opens or closes the viewer's "All N actions" list (the A key), and puts focus in it when it opens. */
function toggleAllActions() {
  const next = !(readOpen(ALL_ACTIONS_ID) ?? false);
  writeOpen(ALL_ACTIONS_ID, next);
  if (!next) return;
  requestAnimationFrame(() => {
    const root = [...document.querySelectorAll<HTMLElement>(`[data-disclosure="${ALL_ACTIONS_ID}"]`)].find((el) => el.getClientRects().length > 0);
    root?.querySelector<HTMLElement>('[data-slot="collapsible-content"] input, [data-slot="collapsible-content"] button')?.focus({ preventScroll: true });
    root?.scrollIntoView({ block: "nearest" });
  });
}
