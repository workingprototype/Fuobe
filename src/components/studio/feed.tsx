"use client";

import { Cloud, Copy, Cpu, Download, FolderDown, Heart, MoreHorizontal, PencilLine, Play, RotateCcw, Sparkles, Trash2, Wrench, X } from "lucide-react";
import { ENGINE_WORDS } from "@/lib/engine-error";
import { useQueryClient } from "@tanstack/react-query";
import { pendingWords } from "@/lib/pending-words";
import { refreshPriceChecks } from "@/lib/hosted";
import { openGpuSetup } from "@/hooks/use-gpu";
import { useLocalJob } from "@/components/gpu/computer-runner";
import { FILE_TROUBLE_WORDS, jobFraction, jobWords, POOL_WORDS } from "@/lib/relay";
import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { OPERATION_LABELS, type Generation, type GenerationRequest } from "@/lib/catalog/types";
import { useOptionalCatalog } from "./catalog";
import { TroubleDetails } from "@/components/gpu/trouble";
import { RunTroubleActions } from "@/components/gpu/run-trouble-actions";
import { GpuFileSteps } from "@/components/gpu/file-steps";
import { goesToPool, useCreateGeneration, useGenerationActions, useMakingRuns, usePlaceName, useStatus } from "@/lib/api";
import { runStage, shownMaking, STAGE_WORDS, tileBox, tileCount } from "@/lib/run-stage";
import { RunAura, RunRing } from "./run-visuals";
import { reducedMotion } from "@/lib/ui-motion";
import { knownPlace } from "@/lib/place-name";
import { retryRequest } from "@/lib/run-place";
import { sameRunSoon } from "@/lib/studio-memory";
import { shownTroubleActions } from "@/lib/site-run";
import { useSiteRun } from "@/components/gpu/use-site-run";
import { isPlaceholder, PLACEHOLDER_CHIP, placeholdersOn } from "@/lib/demo-mode";
import { useSoulFinish } from "./soul-finish";
import { elapsed, formatCost, leftLabel, notePace, ratioValue, timeAgo, timeLeft } from "@/lib/format";
import { downloadHref, downloadName, userTitle } from "@/lib/library";
import { draftRenderPaid, isLayered, shownOutputs } from "@/lib/output-actions";
import { cn } from "@/lib/utils";
import { copyWithToast } from "@/lib/clipboard";
import { toastError } from "@/lib/refusals";
import { TileActions, useCanHover, type RunnerOptions } from "./result-actions";
import { LayersStack, MediaThumb, SmallThumb } from "./result-media";
import { useNow } from "./use-now";
import { ResultsViewSwitch, useResultsView } from "./results-view";
import { GRID_COLUMNS, gridMove, gridSpans, keepGoingPick, keptTiles, listThumbs, runTiles, wideTile, type ResultsView } from "@/lib/results-view";
import { PlaceholderChip } from "@/components/demo-mode";
import { Viewer } from "./viewer";
import { MadeNote } from "./made-note";
import { shownSettings } from "@/lib/catalog/made";
import { NextSteps } from "@/components/nav/next-steps";
import { reservedRowHeight, useArrival, useEnter, useEnterTiles, useFollowRow, useLiveRun, useMakingCard } from "./feed-motion";
import { AiTag, useAiTag } from "./ai-tag";
import { RunWords } from "@/components/run-words";
import { draggableMedia, setMediaDrag } from "@/lib/media-drag";
import { ARROW_DIRS, feedMove } from "@/lib/card-nav";
import { RESULTS_SHORTCUTS } from "@/lib/shortcuts";
import { REVEAL_GROUP, HOVER_REVEAL } from "@/lib/ui-classes";
import { useShortcuts } from "@/components/nav/shortcut-registry";

export { MediaThumb } from "./result-media";
export { downloadName } from "@/lib/library";

/** A result's tile shape: its aspect ratio (the request's or the model's default, from the server). */
export function tileRatio(g: Generation): number {
  if (g.kind === "audio") return 1.6;
  if (g.kind === "text") return 0.85;
  // The shape it was made at (a 5:4 run on a model that makes 4:3 is 4:3).
  const ar = (g.made ? g.made.aspectRatio : g.request.params?.aspectRatio) ?? g.aspectRatio ?? undefined;
  return ratioValue(ar && ar !== "auto" ? ar : undefined, g.kind === "video" ? 16 / 9 : 1);
}

/** The feed's row height, as a variable: a run card's width follows from it and its shape (tileBox). */
const ROW_H = "h-(--tile-h) [--tile-h:14rem] sm:[--tile-h:16rem]";

/**
 * One tile's place in a feed row, at its run's shape: its width is set from the row height, so a card that holds only
 * an overlay (a run on its way) or a few words (a failed run) keeps its full size in the row.
 */
function TileSlot({ ratio, min, children }: { ratio: number; min?: number; children: React.ReactNode }) {
  return (
    <div className={cn("max-w-full shrink-0", ROW_H)} style={{ width: tileBox(ratio, min).width }}>
      {children}
    </div>
  );
}

/**
 * A run between Run and the studio's answer (a moment; on this studio's GPUs it can be longer, while the billing service
 * is tried again): its card shows at once, at the run's shape and count, under its own words, so a press always shows
 * that it was taken. On this studio's GPUs it says "In line", as the run's own tile does once it is made; anywhere
 * else "Starting".
 */
export function MakingTile({ ratio, pool }: { ratio: number; pool?: boolean }) {
  return (
    <div className="relative h-full max-w-full overflow-hidden rounded-xl bg-muted" style={{ aspectRatio: ratio }} data-run-state={pool ? "in-line" : undefined} data-stage="sending">
      <RunAura />
      <div className="absolute inset-x-0 bottom-0 p-3">
        <p className="flex items-start gap-2 text-[13px] font-medium">
          <RunRing fraction={null} stage={pool ? "in-line" : "sending"} />
          <span>{pool ? POOL_WORDS.inLine : STAGE_WORDS.sending}</span>
        </p>
      </div>
    </div>
  );
}

/** A press of Run with no answer yet: the card the run will have, with the words that were sent. */
function MakingGroup({ at, request, pool }: { at: number; request: GenerationRequest; pool: boolean }) {
  useMakingCard(at);
  const catalog = useOptionalCatalog();
  const model = catalog?.getModel(request.modelId);
  const p = request.params ?? {};
  const ar = p.aspectRatio;
  const ratio = ratioValue(ar && ar !== "auto" ? ar : undefined, model?.kind === "video" ? 16 / 9 : 1);
  const count = tileCount(p.numOutputs);
  const title = request.prompt?.trim() || model?.name || STAGE_WORDS.sending;
  const meta = [model?.name, ar && ar !== "auto" ? ar : undefined, p.resolution].filter((x): x is string => !!x);
  return (
    <section data-making className="scroll-mt-20 space-y-2.5" aria-busy="true">
      <header className="min-w-0">
        <h2 className="line-clamp-2 font-heading text-[19px] leading-snug" title={request.prompt ?? undefined}>
          {title}
        </h2>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
          {meta.map((m, i) => (
            <span key={i} className={cn(i > 0 && "before:mr-1.5 before:content-['·']")}>
              {m}
            </span>
          ))}
          <span className={cn(meta.length > 0 && "before:mr-1.5 before:content-['·']")}>just now</span>
        </p>
      </header>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: count }, (_, i) => (
          <TileSlot key={i} ratio={ratio}>
            <MakingTile ratio={ratio} pool={pool} />
          </TileSlot>
        ))}
      </div>
    </section>
  );
}

export function PendingTile({
  g,
  ratio,
  fit,
  head,
  quiet,
}: {
  g: Generation;
  ratio: number;
  /** As tall as its words and buttons need (the Grid and the List): none of them is cut, whatever the tile's width. */
  fit?: boolean;
  /** At its top (the Grid: the run's prompt and its menu). */
  head?: React.ReactNode;
  /** Its progress only: the run's other tiles in the Grid, beside the one that says where it waits and what helps. */
  quiet?: boolean;
}) {
  const { cancel } = useGenerationActions();
  // The clock runs between the job's reports (a fal queue or Higgsfield may report rarely).
  const now = useNow(1000);
  // Running on the ComfyUI on this computer: its live preview (sharper with each step), where it runs, and its step now.
  // Its % and time left come from its own steps then, so they agree with "step 9 of 12".
  const local = useLocalJob(g.id, now);
  useLiveRun(g.id);
  // On this studio's GPUs (hosted runs) a run shows only where it is: "In line" with its place and wait (again after any
  // recovery, its place kept, with no progress from an earlier attempt), then "Creating" with its progress.
  const pool = g.place === "pool";
  const inLine = pool && g.status === "queued";
  // Its tile leaves once it is done (its result, or one plain sentence): the price check before the next Run asks again,
  // so a refusal for runs going (or the line's wait) doesn't outlast it.
  const qc = useQueryClient();
  useEffect(() => (pool ? () => refreshPriceChecks(qc) : undefined), [pool, qc]);
  const { label, place } = pendingWords(g, local && jobWords(local.job, g.kind, g.message ?? undefined, local.comfy));
  const steps = local ? jobFraction(local.job) : null;
  const saving = local && (local.job.phase === "saving" || local.job.phase === "done");
  const fraction = local ? (saving ? null : steps) : inLine ? null : g.progress;
  const pct = fraction != null ? Math.round(fraction * 100) : null;
  // When progress moved (not every poll: each one rewrites updatedAt) gives the pace, so the time left.
  // Keyed by id: a chain's tile moves on to its next step's generation.
  const report = local ? steps : g.status === "running" ? g.progress : null;
  const at = local ? now : g.updatedAt;
  const [track, setTrack] = useState(() => ({ id: g.id, pace: notePace(null, at, report) }));
  const pace = track.id === g.id ? notePace(track.pace, at, report) : notePace(null, at, report);
  if (track.id !== g.id || pace !== track.pace) setTrack({ id: g.id, pace });
  const left = !saving && pace.first && pace.last ? timeLeft(pace.first, pace.last, now) : null;
  // The bar: the steps, or how much of the result has reached the studio.
  const bar = saving ? Math.round((local.job.phase === "done" ? 1 : (local.job.saved ?? 0)) * 100) : pct;
  const where = local ? (local.here ? "Keep this tab open" : "Running in another Fuobe tab") : null;
  // A live frame: from the ComfyUI on this computer, or (Working on the workers) the latest preview picture.
  const frame = local?.preview ?? (g.status === "running" ? g.preview : undefined);
  // Waiting for its own GPU or key to come back: what helps meanwhile, and until when it waits.
  const waiting = g.status === "queued" ? g.waiting : undefined;
  const until = waiting?.until && waiting.until > now ? new Date(waiting.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  // Its stage: the card's look, its ring, and what a screen reader hears when it moves on.
  const st = runStage(g, local ? { fraction: steps, saving: !!saving } : null) ?? { stage: "creating" as const, fraction: null };
  const ring = st.stage === "in-line" || st.stage === "warming" || saving ? null : fraction;
  return (
    // max-w-full: in a grid row stretched by a taller neighbour (a card with a footer), h-full + aspect-ratio would
    // otherwise make the tile wider than its column and spill over the next card.
    <div
      className={fit ? "relative flex h-full min-h-fit max-w-full flex-col overflow-hidden rounded-xl bg-muted" : "relative h-full max-w-full overflow-hidden rounded-xl bg-muted"}
      style={fit ? undefined : { aspectRatio: ratio }}
      data-run-state={pool ? (inLine ? "in-line" : "working") : undefined}
      data-stage={st.stage}
    >
      <RunAura />
      {frame && (
        // eslint-disable-next-line @next/next/no-img-element -- a live frame (a blob: address, or the run's own preview picture)
        <img
          src={frame}
          alt=""
          data-run-preview
          // Shown once a frame decodes (a frame that doesn't keeps the living fill).
          onLoad={(e) => (e.currentTarget.style.opacity = "1")}
          onError={(e) => (e.currentTarget.style.opacity = "0")}
          className="absolute inset-0 size-full object-cover opacity-0 transition-opacity duration-(--motion-slow)"
        />
      )}
      {head}
      <div
        className={
          fit
            ? "relative mt-auto flex items-end justify-between gap-2 bg-gradient-to-t from-background/85 via-background/45 to-transparent p-3 pt-6"
            : "absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-background/85 via-background/45 to-transparent p-3 pt-10"
        }
      >
        <div className="min-w-0">
          {/* Always a sign it is on its way (a ring: its progress, or turning), with the run's own words beside it. */}
          <p title={label} className="flex items-start gap-2 text-[13px] leading-snug font-medium">
            <RunRing fraction={ring} stage={st.stage} />
            <span className={fit ? undefined : "line-clamp-2"}>
              <RunWords g={g} words={label} />
            </span>
          </p>
          {place && !quiet && (
            <p title={place} className={cn(!fit && "line-clamp-2", "pl-6 text-[11px] text-muted-foreground")}>
              {place}
            </p>
          )}
          {where && (
            <p title={where} className={cn(!fit && "line-clamp-2", "pl-6 text-[11px] text-muted-foreground")}>
              {where}
            </p>
          )}
          <p className="mt-0.5 flex flex-wrap gap-x-1.5 pl-6 text-[11px] text-muted-foreground tabular-nums">
            {pct != null && <span>{pct}%</span>}
            <span className={cn(pct != null && "before:mr-1.5 before:content-['·']")}>{elapsed(g.createdAt, Math.max(now, g.createdAt))}</span>
            {left != null && <span className="before:mr-1.5 before:content-['·']">{leftLabel(left)}</span>}
            {until && <span className="before:mr-1.5 before:content-['·']">waits until {until}</span>}
          </p>
          {/* Run with your key moves this run (and the rest of its batch not handed over yet) to the key, in one server call. */}
          {waiting && !quiet && <RunTroubleActions g={g} className="mt-1.5 pl-6" actions={waiting.actions} skip={["retry"]} max={2} compact />}
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              onClick={(e) => {
                e.stopPropagation();
                void cancel(g);
              }}
              className="grid size-7 shrink-0 place-items-center rounded-full bg-background/70 text-muted-foreground backdrop-blur transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              aria-label="Cancel"
            >
              <X className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Cancel</TooltipContent>
        </Tooltip>
      </div>
      {bar != null && (
        <div className="absolute inset-x-0 top-0 h-0.5 bg-transparent">
          <div className="h-full origin-left bg-primary transition-transform duration-(--motion-slow) ease-standard" style={{ transform: `scaleX(${bar / 100})` }} />
        </div>
      )}
      {/* What a screen reader hears as it moves on: the stage, not every percent. */}
      <span className="sr-only" role="status" aria-live="polite">
        {STAGE_WORDS[st.stage]}
      </span>
    </div>
  );
}

/** The sentences about the person's own files: the same run would only fail again, so changing the draft comes first. */
const FILE_TROUBLE: readonly string[] = [...Object.values(FILE_TROUBLE_WORDS), ENGINE_WORDS["no-sound"], ENGINE_WORDS["unreadable-input"]];

/** A failed run on this studio's GPUs: its model picker, with the run's settings back in the composer. */
const SIMILAR_MODEL = { kind: "pick-model", label: "Try a similar model" } as const;

/** The causes a failed tile offers no Retry for (src/lib/diagnose.ts): only a fix on the GPU helps. */
const NO_RETRY_CAUSES: readonly string[] = ["gpu-comfy-known", "gpu-model-file"];

/** A failed run's card is never narrower than this shape (width over height): its words and buttons need the room. */
const FAILED_MIN_SHAPE = 0.8;

/** A failed tile narrower than this (in px, at the feed's 224 px height) shows two trouble buttons, not three. */
const NARROW_TILE_PX = 260;

/**
 * A run that didn't make anything. `onReuse` (the feed's Reuse: the draft comes back to change): for a run on this
 * studio's GPUs that failed on the person's own files, Reuse is the main button and Retry the quiet second.
 */
export function FailedTile({
  g,
  ratio,
  onRetry,
  onReuse,
  fit,
  head,
}: {
  g: Generation;
  ratio: number;
  onRetry: () => void;
  onReuse?: () => void;
  /** As tall as its words and buttons need (the Grid and the List): none of them is cut, whatever the tile's width. */
  fit?: boolean;
  /** Above its words (the Grid: the run's prompt and its menu). */
  head?: React.ReactNode;
}) {
  const create = useCreateGeneration();
  const feed = useContext(FeedCtx);
  const catalog = useOptionalCatalog();
  const trouble = g.status === "failed" ? g.trouble : undefined;
  // Hosted runs: a run that failed on the person's own GPU or key can run once on this studio's GPUs instead, when they
  // take it (on its key: its open version); one that went there by itself says so.
  const site = usePlaceName();
  const siteRun = useSiteRun(g);
  const actions = trouble ? shownTroubleActions(trouble.actions, !!site) : [];
  // A run on this studio's GPUs that couldn't finish: one plain sentence (the server's), nothing technical.
  const poolFailed = g.place === "pool" && g.status === "failed";
  const reuseFirst = poolFailed && !!onReuse && FILE_TROUBLE.includes(g.error ?? "");
  const shape = Math.max(ratio, FAILED_MIN_SHAPE);
  const narrow = shape * 224 < NARROW_TILE_PX;
  const [retrying, setRetrying] = useState(false);
  // Retry can't help a known ComfyUI problem or a missing model file: the same run would stop the same way. Nor is it
  // offered for a run that went to this studio's GPUs by itself (it runs there now).
  const retryHelps = !NO_RETRY_CAUSES.includes(trouble?.cause ?? "") && !siteRun.moved;
  return (
    <div
      className={fit ? "flex h-full max-w-full flex-col justify-between rounded-xl border bg-muted/40 p-3" : "flex h-full max-w-full flex-col justify-between overflow-hidden rounded-xl border bg-muted/40 p-3"}
      style={fit ? undefined : { aspectRatio: shape }}
      data-stage={g.status}
    >
      <div className={fit ? "flex flex-col gap-1" : "flex min-h-0 flex-col gap-1 overflow-hidden"}>
        {head}
        {poolFailed ? (
          <>
            <p className={cn("shrink-0 text-[13px] leading-snug font-medium break-words", fit ? undefined : narrow ? "line-clamp-4" : "line-clamp-5")}>{g.error || POOL_WORDS.failed}</p>
            {/* The cleaned technical reason, when this studio shows it (Settings → Failed runs). */}
            <TroubleDetails details={g.errorDetail ? `Details: ${g.errorDetail}` : undefined} className="min-h-0" />
          </>
        ) : siteRun.moved ? (
          // Its own GPU couldn't make it, so it went to this studio's GPUs by itself: the new run's card shows its progress.
          <p className={cn("shrink-0 text-[13px] leading-snug font-medium break-words", fit ? undefined : narrow ? "line-clamp-4" : "line-clamp-5")}>{siteRun.moved}</p>
        ) : (
          <>
            <p className="shrink-0 text-[13px] font-medium">{g.status === "canceled" ? "Canceled" : "Couldn't generate this one"}</p>
            {g.error && <p className={cn("shrink-0 text-[12px] leading-snug break-words whitespace-pre-line text-muted-foreground", fit ? undefined : narrow ? "line-clamp-4" : "line-clamp-5")}>{g.error}</p>}
            {/* An account's own GPU or key: what came back, small, for the curious (the first thing cut when room is short). */}
            <TroubleDetails details={trouble?.details} className="min-h-0" />
          </>
        )}
      </div>
      {/* A model file missing on the account's GPU: the file, where it goes, and where to get it. */}
      {g.status === "failed" && (g.fix?.code === "comfy_missing_model" || trouble?.cause === "gpu-model-file") && (
        <GpuFileSteps gpuRef={g.presetId ? `preset:${g.presetId}` : `model:${g.modelId}#${g.op}`} className="mt-2 shrink-0" />
      )}
      {/* In a studio, Pick another model brings its settings back into the composer and opens its model picker. */}
      {trouble && (
        <RunTroubleActions
          g={g}
          reuse={feed?.reuse}
          model={catalog?.getModel(g.modelId)}
          className="mt-2 shrink-0"
          actions={siteRun.actions(actions)}
          skip={["retry"]}
          max={narrow ? 2 : 3}
          compact
          context="run"
          more={siteRun.more}
        />
      )}
      {/* A run with no buttons of its own that the other place can make: Run on it. */}
      {!trouble && !poolFailed && siteRun.offered && (
        <RunTroubleActions g={g} reuse={feed?.reuse} model={catalog?.getModel(g.modelId)} className="mt-2 shrink-0" actions={siteRun.actions([])} max={1} compact context="run" more={siteRun.more} />
      )}
      {/* A run on this studio's GPUs that didn't come out right: another model, a tap away, beside Retry. */}
      {poolFailed && !reuseFirst && !trouble && (
        <RunTroubleActions
          g={g}
          reuse={feed?.reuse}
          model={catalog?.getModel(g.modelId)}
          className="mt-2 shrink-0"
          actions={[SIMILAR_MODEL]}
          max={1}
          compact
          context="run"
        />
      )}
      <div className="mt-2 flex shrink-0 flex-wrap gap-1.5">
        {reuseFirst && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onReuse?.();
            }}
            title="Load prompt, model and settings into the composer"
            className="inline-flex h-7 w-fit items-center gap-1.5 rounded-full bg-highlight px-2.5 text-[12px] font-medium text-highlight-foreground hover:opacity-90"
          >
            <RotateCcw className="size-3" /> Reuse
          </button>
        )}
        {g.status === "failed" && g.fix && (
          // Something was missing on the GPU: the guided fix shows what, and how to add it.
          <button
            onClick={(e) => {
              e.stopPropagation();
              openGpuSetup({ ref: g.presetId ? `preset:${g.presetId}` : `model:${g.modelId}#${g.op}`, name: g.presetName ?? g.modelName });
            }}
            className="inline-flex h-7 w-fit items-center gap-1.5 rounded-full bg-highlight px-2.5 text-[12px] font-medium text-highlight-foreground hover:opacity-90"
          >
            <Wrench className="size-3" /> Fix it
          </button>
        )}
        {retryHelps && (
          <button
            disabled={create.isPending || retrying}
            onClick={(e) => {
              e.stopPropagation();
              // A second click a moment later starts nothing more (each run is billed or uses the GPU).
              setRetrying(true);
              setTimeout(() => setRetrying(false), 3000);
              onRetry();
            }}
            className={
              reuseFirst
                ? // After Reuse, the quiet second: the same files would only fail again.
                  "inline-flex h-7 w-fit items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-70"
                : g.status === "failed" && g.fix
                  ? "inline-flex h-7 w-fit items-center gap-1.5 rounded-full bg-secondary px-2.5 text-[12px] font-medium hover:bg-accent disabled:opacity-70"
                  : // The way on from here: the run again, a press away.
                    "inline-flex h-7 w-fit items-center gap-1.5 rounded-full bg-primary px-3 text-[12px] font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none disabled:opacity-70"
            }
          >
            <RotateCcw className="size-3" /> {g.retryLabel ?? "Retry"}
          </button>
        )}
        {/* Change the words or settings first: the run comes back into the composer (as the header's Reuse). */}
        {onReuse && !reuseFirst && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onReuse();
            }}
            title="Load prompt, model and settings into the composer"
            className="inline-flex h-7 w-fit items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <PencilLine className="size-3" /> Reuse
          </button>
        )}
      </div>
    </div>
  );
}

/** Seedance draft mode: render the chosen 480p take again at 1080p with the same seed and settings. */
export function useFinalizeDraft() {
  const create = useCreateGeneration();
  return (g: Generation, draftId: string) =>
    create.mutate(
      { feature: g.feature, modelId: g.modelId, op: "finalize", prompt: g.request.prompt, params: { draftId, resolution: "1080p", duration: g.request.params?.duration } },
      { onSuccess: () => toast.success("Rendering the final 1080p version"), onError: (e) => toastError(e) },
    );
}

// ---------------------------------------------------------------------------
// Feed: one stable context for every group, so a poll or a keystroke re-renders only what changed.

interface FeedApi {
  open: (g: Generation, index: number) => void;
  retry: (g: Generation) => void;
  runner: RunnerOptions;
  reuse?: (g: Generation) => void;
  /** Pictures and clips carry an "AI-generated" tip (hosted runs on). */
  aiTag?: boolean;
}

const FeedCtx = createContext<FeedApi | null>(null);

function useFeed(): FeedApi {
  const c = useContext(FeedCtx);
  if (!c) throw new Error("GenerationGroup outside Feed");
  return c;
}

function DraftButton({ g, draftId }: { g: Generation; draftId: string }) {
  const finalize = useFinalizeDraft();
  const placeholders = placeholdersOn(useStatus().data?.demoMode);
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        finalize(g, draftId);
      }}
      className="absolute top-2 left-2 inline-flex h-7 items-center gap-1 rounded-full bg-black/55 pr-2.5 pl-2 text-[12px] font-medium text-white backdrop-blur transition-colors hover:bg-black/75"
    >
      <Sparkles className="size-3.5" /> Draft · render 1080p{draftRenderPaid(placeholders)}
    </button>
  );
}

/** Results drag into the composer by their address (src/lib/media-drag.ts). */
const FEED_ORIGIN = () => (typeof window === "undefined" ? "http://localhost" : window.location.origin);

/**
 * Arrow keys from a tile's Open button to the next one that way in its feed: in the Grid, the nearest tile that way in
 * the same row or column on screen (its rows follow the width; lib/results-view.ts gridMove); in List and Large, where
 * each run is a row of its results, through the row and on to the run above or below (lib/card-nav.ts feedMove).
 */
function moveInFeed(from: HTMLElement, key: string): boolean {
  const feed = from.closest("[data-feed]");
  if (!feed) return false;
  let el: HTMLElement | undefined;
  if (feed.getAttribute("data-feed") === "grid") {
    const dir = ARROW_DIRS[key];
    if (!dir) return false;
    const opens = [...feed.querySelectorAll<HTMLElement>("[data-feed-open]")];
    const boxes = opens.map((o) => {
      const r = o.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    el = opens[gridMove(boxes, opens.indexOf(from), dir)];
  } else {
    const tiles = [...feed.querySelectorAll(":scope > [data-gen-id]")].map((g) => [...g.querySelectorAll<HTMLElement>("[data-feed-open]")]);
    const group = tiles.findIndex((t) => t.includes(from));
    if (group < 0) return false;
    const to = feedMove(key, { group, tile: tiles[group].indexOf(from) }, tiles.map((t) => t.length));
    el = to ? tiles[to.group][to.tile] : undefined;
  }
  if (!el) return false;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * The keyboard's way into a result tile (and a screen reader's): an Open button over the whole tile, a sibling of its
 * action buttons, so no button sits inside another. The arrow keys move between results from it.
 */
function OpenTarget({ g, index, count, className }: { g: Generation; index: number; count: number; className?: string }) {
  const feed = useFeed();
  return (
    <button
      type="button"
      aria-label={`Open “${userTitle(g)}”${count > 1 ? ` · ${index + 1} of ${count}` : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        feed.open(g, index);
      }}
      data-feed-open=""
      onKeyDown={(e) => {
        // The arrows move between results; a part that keeps its keys, and keys held with a modifier, are left alone.
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.currentTarget.closest("[data-hotkeys-off]")) return;
        if (moveInFeed(e.currentTarget, e.key)) e.preventDefault();
      }}
      className={cn("pointer-events-none absolute inset-0", className ?? "rounded-xl", "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")}
    />
  );
}

const SHOW_ON_HOVER = "opacity-0 transition-opacity duration-100 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100";

const OutputTile = memo(function OutputTile({ g, index, ratio, layered, count }: { g: Generation; index: number; ratio: number; layered?: boolean; count: number }) {
  const feed = useFeed();
  const canHover = useCanHover();
  // Actions mount on first hover / focus / tap: a long feed shouldn't hold thousands of menus and tooltips.
  const [hot, setHot] = useState<false | "bar" | "menu">(false);
  const o = g.outputs[index];
  const audio = o.kind === "audio";
  const ctx = useMemo(() => ({ reuse: !!feed.reuse, runAgain: true }), [feed.reuse]);
  const arrive = useArrival<HTMLDivElement>(g.id, index);
  return (
    // The tile opens on click; keyboards and screen readers use the Open button over it (a sibling of
    // the action buttons, so no button sits inside another).
    <div
      ref={arrive}
      onClick={() => feed.open(g, index)}
      draggable={draggableMedia(o, FEED_ORIGIN())}
      onDragStart={(e) => setMediaDrag(e.dataTransfer, o, FEED_ORIGIN())}
      onPointerEnter={(e) => e.pointerType === "mouse" && !hot && setHot("bar")}
      onFocus={() => canHover && !hot && setHot("bar")}
      className="group/tile relative h-56 max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-muted sm:h-64"
      style={{ aspectRatio: audio ? 1.6 : layered ? Math.max(ratio, 0.8) : ratio }}
    >
      {layered ? <LayersStack g={g} /> : <MediaThumb output={o} g={g} inset={!canHover || g.favorite} />}
      <OpenTarget g={g} index={index} count={count} />
      {o.draftId && <DraftButton g={g} draftId={o.draftId} />}
      {/* A placeholder says so on the picture itself, with the ways out (a text card keeps its header clear: the chip goes at the bottom). */}
      <PlaceholderChip
        g={g}
        overlay
        className={cn("absolute", o.kind === "text" ? "bottom-2" : o.draftId ? "top-11" : "top-2", audio && canHover && "group-focus-within/tile:opacity-0 group-hover/tile:opacity-0 focus-within:opacity-100! has-data-[state=open]:opacity-100!")}
      />
      {g.favorite && <Heart className={cn("absolute top-2 right-2 size-4 fill-highlight text-highlight drop-shadow", audio && canHover && "group-focus-within/tile:opacity-0 group-hover/tile:opacity-0")} />}
      {feed.aiTag && (o.kind === "image" || o.kind === "video") && (
        // Above the action bar while it shows, so the tip stays in reach.
        <AiTag className={cn("absolute bottom-2 left-2 z-10", canHover && "transition-transform group-focus-within/tile:-translate-y-10 group-hover/tile:-translate-y-10")} />
      )}
      {canHover && hot === "bar" && (
        <TileActions
          g={g}
          index={index}
          ctx={ctx}
          opts={feed.runner}
          // Audio keeps its player at the bottom: its actions go along the top.
          tone={audio ? "surface" : "media"}
          className={cn(audio ? "absolute inset-x-0 top-0 p-2" : "absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent p-2 pt-8", SHOW_ON_HOVER)}
        />
      )}
      {!canHover &&
        (hot === "menu" ? (
          <TileActions g={g} index={index} ctx={ctx} opts={feed.runner} menuOnly className={cn("absolute right-2", g.favorite ? "top-8" : "top-2")} />
        ) : (
          <button
            aria-label="More actions"
            onClick={(e) => {
              e.stopPropagation();
              setHot("menu");
            }}
            className={cn("absolute right-2 grid size-8 place-items-center rounded-lg bg-black/45 text-white backdrop-blur", g.favorite ? "top-8" : "top-2")}
          >
            <MoreHorizontal className="size-4" />
          </button>
        ))}
    </div>
  );
});

/** One request: the user's words in serif, a meta line, then its outputs (or progress / failure). */
export const GenerationGroup = memo(function GenerationGroup({ g, newest, first }: { g: Generation; newest?: boolean; /** The feed's top request (newest first). */ first?: boolean }) {
  const feed = useFeed();
  // A run on this studio's GPUs is headed with their place name ("Our GPUs").
  const site = (usePlaceName() ?? knownPlace()).label;
  // A run on a linked Fuobe is headed with that Fuobe's name.
  const linkedName = useStatus().data?.remote?.placeName ?? "A linked Fuobe";
  const ratio = tileRatio(g);
  const active = g.status === "queued" || g.status === "running";
  const placeholders = tileCount(g.request.params?.numOutputs);
  const enter = useEnter<HTMLElement>(g.id, active, g.createdAt);
  // The top run on its way, with one picture to come: its next-steps row will land under it, so its room is kept now.
  const reserve = first && active && placeholders === 1 ? reservedRowHeight() : 0;
  const layered = g.status === "succeeded" && isLayered(g);
  const shown = shownOutputs(g);
  const p = g.request.params ?? {};
  const made = shownSettings(g);
  // A layout run says so, with its box count (Edit layout reopens them).
  const boxes = (p.extra?.layout as { items?: unknown[] } | undefined)?.items?.length;
  const meta = [
    g.request.step?.label,
    boxes ? `Layout · ${boxes} box${boxes === 1 ? "" : "es"}` : undefined,
    g.presetName,
    g.modelName ?? g.modelId,
    OPERATION_LABELS[g.op],
    // What it was made at (a 2K run on a model that makes up to 1080p reads 1080p; the line under says so).
    made.aspectRatio,
    made.resolution,
    made.duration ? `${made.duration >= 1000 ? made.duration / 1000 : made.duration}s` : undefined,
  ].filter((x, i, all) => x && all.indexOf(x) === i);

  return (
    <section ref={enter} data-gen-id={g.id} className={cn("scroll-mt-20 space-y-2.5 [contain-intrinsic-size:auto_330px] [content-visibility:auto]", REVEAL_GROUP)}>
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="line-clamp-2 font-heading text-[19px] leading-snug" title={g.prompt ?? undefined}>
            {userTitle(g)}
          </h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              {g.engine === "open" ? <Cpu className="size-3" /> : <Cloud className="size-3" />}
              {g.provider === "mock" ? "Placeholder" : g.provider === "local" ? "Browser" : g.provider === "remote" ? linkedName : g.place === "pool" ? site : g.engine === "open" ? "Open source" : "Cloud"}
            </span>
            {meta.map((m, i) => (
              <span key={i} className="before:mr-1.5 before:content-['·']">
                {m}
              </span>
            ))}
            <span className="before:mr-1.5 before:content-['·']">{timeAgo(g.createdAt)}</span>
            {/* A run its provider never took (a refused key, an empty balance) cost nothing: said, not priced. */}
            {/* On this studio's GPUs (hosted runs): the billing service's words for its charge, or that it cost nothing. */}
            {g.stage === "checking" ? <span className="before:mr-1.5 before:content-['·']">Checking</span> : null}
            {g.place === "pool" ? (
              g.notCharged ? (
                <span className="before:mr-1.5 before:content-['·']">Not charged</span>
              ) : g.charge ? (
                <span className="before:mr-1.5 before:content-['·']">{g.charge}</span>
              ) : null
            ) : g.costUsd && g.notBilled ? (
              <span className="before:mr-1.5 before:content-['·']">Not billed</span>
            ) : g.costUsd ? (
              <span className="font-mono before:mr-1.5 before:content-['·']">{formatCost(g.costUsd)}</span>
            ) : null}
          </p>
          <MadeNote g={g} className="mt-0.5" />
        </div>
        <RunActions g={g} />
      </header>
      <div className="flex flex-wrap gap-2">
        {active &&
          Array.from({ length: placeholders }, (_, i) => (
            <TileSlot key={i} ratio={ratio}>
              <PendingTile g={g} ratio={ratio} />
            </TileSlot>
          ))}
        {(g.status === "failed" || g.status === "canceled") && (
          <TileSlot ratio={ratio} min={FAILED_MIN_SHAPE}>
            <FailedTile g={g} ratio={ratio} onRetry={() => feed.retry(g)} onReuse={feed.reuse ? () => feed.reuse?.(g) : undefined} />
          </TileSlot>
        )}
        {g.status === "succeeded" &&
          (layered ? (
            <OutputTile g={g} index={0} ratio={ratio} layered count={1} />
          ) : (
            shown.map((i) => <OutputTile key={g.outputs[i].url} g={g} index={i} ratio={ratio} count={shown.length} />)
          ))}
      </div>
      {/* Under the newest result: where it can go next, with it attached. A group with several takes has none: which one to take on is picked on its tile. */}
      {newest && !layered && shown.length === 1 && <NextStepsRow g={g} index={shown[0]} />}
      {reserve > 0 && <div aria-hidden style={{ height: reserve }} />}
    </section>
  );
});

/**
 * A run's own buttons: Reuse (its words, model and settings back in the composer) and the ⋯ menu (Copy prompt, Run
 * again, favorites, Download, Delete). Where a pointer can hover, they show on hover and keyboard focus.
 */
function RunActions({
  g,
  compact,
  menu,
  className,
}: {
  g: Generation;
  /** A List row: on a narrow feed, Reuse is its icon (its name stays its label). */
  compact?: boolean;
  /** The ⋯ menu alone (the Grid's tile for a run on its way, or one that made nothing): Reuse is in it, or on the tile. */
  menu?: boolean;
  className?: string;
}) {
  const feed = useFeed();
  const active = g.status === "queued" || g.status === "running";
  const { favorite, trash } = useGenerationActions();
  const layered = g.status === "succeeded" && isLayered(g);
  const shown = shownOutputs(g);
  const single = g.status === "succeeded" && shown.length === 1 ? g.outputs[shown[0]] : null;
  const singleName = single ? downloadName(g, single, shown[0]) : "";
  return (
    <div className={cn("flex shrink-0 items-center gap-0.5", HOVER_REVEAL, className)}>
      {feed.reuse &&
        !menu &&
        (compact ? (
          <button
            onClick={() => feed.reuse?.(g)}
            title="Load prompt, model and settings into the composer"
            aria-label="Reuse"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
            <span className="hidden @md:inline">Reuse</span>
          </button>
        ) : (
          <button
            onClick={() => feed.reuse?.(g)}
            title="Load prompt, model and settings into the composer"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RotateCcw className="size-3.5" /> Reuse
          </button>
        ))}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="More">
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* A failed or stopped run's tile has Reuse among its own buttons. */}
          {menu && active && feed.reuse && (
            <DropdownMenuItem onSelect={() => feed.reuse?.(g)}>
              <PencilLine /> Reuse
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => void copyWithToast(g.prompt ?? "", "Prompt copied")}
          >
            <Copy /> Copy prompt
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => feed.retry(g)}>
            <RotateCcw /> Run again
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void favorite(g)}>
            <Heart /> {g.favorite ? "Remove from favorites" : "Add to favorites"}
          </DropdownMenuItem>
          {single && !layered && (
            <DropdownMenuItem asChild>
              <a href={downloadHref(single.url, singleName)} download={singleName}>
                <Download /> Download
              </a>
            </DropdownMenuItem>
          )}
          {g.status === "succeeded" && g.outputs.length > 1 && (
            <DropdownMenuItem asChild>
              <a href={`/api/generations/zip?ids=${g.id}`} download>
                <FolderDown /> Download all ({g.outputs.length})
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void trash([g])}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grid and List: the same results, the same tiles for runs on their way or that made nothing, the same viewer.

/** A clip's tile says it is a clip (it plays on hover, and in the viewer). */
function PlayMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("pointer-events-none absolute grid place-items-center rounded-full bg-black/55 text-white backdrop-blur", className)}>
      <Play className="size-[45%] translate-x-[6%] fill-current" />
    </span>
  );
}

/**
 * The Grid's columns: two on a phone, then three, four and five as the feed widens (six on the widest). Every row is at
 * least as tall as a column is wide (a square), and taller when a tile's words need it: every tile in the row then
 * grows with it (pictures cover their tile), so no row has a band left empty under its pictures.
 */
const GRID_COLS =
  "grid grid-cols-[repeat(var(--cols),minmax(0,1fr))] auto-rows-[minmax(calc((100cqw_-_(var(--cols)_-_1)_*_var(--gap))_/_var(--cols)),auto)] gap-(--gap) [--cols:2] [--gap:0.5rem] @lg:[--cols:3] @3xl:[--cols:4] @3xl:[--gap:0.75rem] @5xl:[--cols:5] @7xl:[--cols:6]";

/** A Grid tile's place: its row's height (square, or taller beside a tile with many words), its media covering it. */
const GRID_CELL = "relative min-w-0";

/** A Grid tile for a run on its way, or one that made nothing: its card fills its place, and the row grows with its words. */
const GRID_NOTE = "relative grid min-w-0";

/** How many columns a Grid tile takes on each grid (GRID_COLUMNS, in order): written out whole, for the style sheet. */
const GRID_SPAN: readonly (readonly string[])[] = [
  ["col-span-1", "col-span-2"],
  ["@lg:col-span-1", "@lg:col-span-2", "@lg:col-span-3"],
  ["@3xl:col-span-1", "@3xl:col-span-2", "@3xl:col-span-3", "@3xl:col-span-4"],
  ["@5xl:col-span-1", "@5xl:col-span-2", "@5xl:col-span-3", "@5xl:col-span-4", "@5xl:col-span-5"],
  ["@7xl:col-span-1", "@7xl:col-span-2", "@7xl:col-span-3", "@7xl:col-span-4", "@7xl:col-span-5", "@7xl:col-span-6"],
];

/**
 * Each Grid tile's column classes, in the feed's order (presses of Run first, then every run's tiles): the tiles that say
 * why a run made nothing or where it waits take two columns, and the tile before one widens to fill what would be left
 * empty in its row (lib/results-view.ts gridSpans). Only what differs from the narrower grid is written.
 */
function gridSpanClasses(wide: readonly boolean[]): string[] {
  const all = GRID_COLUMNS.map((cols) => gridSpans(wide, cols));
  return wide.map((_, i) => {
    let before = 1;
    const out: string[] = [];
    all.forEach((spans, n) => {
      if (spans[i] !== before) out.push(GRID_SPAN[n][spans[i] - 1]);
      before = spans[i];
    });
    return out.join(" ");
  });
}

/**
 * The top of a Grid tile for a run on its way, or one that made nothing: which run it is (its prompt, for the eye: the
 * tile is named by it) and the run's ⋯ menu.
 */
function RunHead({ g }: { g: Generation }) {
  return (
    <div className="flex items-start gap-1">
      <p aria-hidden title={g.prompt ?? undefined} className="line-clamp-2 min-w-0 flex-1 text-[12px] leading-snug break-words text-muted-foreground">
        {userTitle(g)}
      </p>
      <RunActions g={g} menu className="-mt-1.5 -mr-1.5" />
    </div>
  );
}

/**
 * One result in the Grid: its picture or clip poster covering a square tile. Where a pointer can hover, its prompt and
 * its actions show on hover (and keyboard focus); on a touch screen its prompt always shows, with every action in its ⋯.
 */
const GridResultTile = memo(function GridResultTile({
  g,
  index,
  layered,
  count,
  span,
}: {
  g: Generation;
  index: number;
  layered: boolean;
  count: number;
  /** Its column classes (gridSpanClasses). */
  span?: string;
}) {
  const feed = useFeed();
  const canHover = useCanHover();
  // Actions mount on first hover / focus / tap, as on the Large view's tiles.
  const [hot, setHot] = useState<false | "bar" | "menu">(false);
  const o = g.outputs[index];
  const audio = o.kind === "audio";
  const ctx = useMemo(() => ({ reuse: !!feed.reuse, runAgain: true }), [feed.reuse]);
  const arrive = useArrival<HTMLDivElement>(g.id, index);
  const placeholder = isPlaceholder(g);
  // The AI-generated tip sits beside the prompt's last line, clear of the actions.
  const tagged = !!feed.aiTag && (o.kind === "image" || o.kind === "video");
  // A transcript or script: its words stay clear of the card's own text, on a band of the card below it.
  const text = o.kind === "text";
  const surface = audio || text;
  // For the eye: the tile's Open button already says its prompt to a screen reader.
  const words = (
    <p
      aria-hidden
      className={cn("line-clamp-1 text-[12px] leading-snug font-medium @[12rem]:line-clamp-2", audio ? "text-brand-text" : text ? "text-foreground" : "text-white", tagged && "pl-7")}
      title={g.prompt ?? undefined}
    >
      {userTitle(g)}
    </p>
  );
  const bar = canHover && hot === "bar" && <TileActions g={g} index={index} ctx={ctx} opts={feed.runner} tone={surface ? "surface" : "media"} />;
  return (
    <div
      ref={arrive}
      data-gen-id={g.id}
      onClick={() => feed.open(g, index)}
      draggable={draggableMedia(o, FEED_ORIGIN())}
      onDragStart={(e) => setMediaDrag(e.dataTransfer, o, FEED_ORIGIN())}
      onPointerEnter={(e) => e.pointerType === "mouse" && !hot && setHot("bar")}
      onFocus={() => canHover && !hot && setHot("bar")}
      className={cn("group/tile @container cursor-zoom-in overflow-hidden rounded-xl bg-muted", GRID_CELL, span)}
    >
      {/* Out of the flow: the row sets the tile's height, and the picture covers it, whatever its shape. */}
      <div className="absolute inset-0">
        {layered ? (
          <LayersStack g={g} />
        ) : (
          // A text card ends above the band its prompt shows on (always on a touch screen).
          <MediaThumb output={o} g={g} inset={!canHover || g.favorite} tag={placeholder && text ? PLACEHOLDER_CHIP : undefined} className={text && !canHover ? "pb-12" : undefined} />
        )}
      </div>
      <OpenTarget g={g} index={index} count={count} />
      {o.draftId && <DraftButton g={g} draftId={o.draftId} />}
      {o.kind !== "text" && <PlaceholderChip g={g} overlay className={cn("absolute", o.draftId ? "top-11" : "top-2")} />}
      {o.kind === "video" && !layered && !o.draftId && !placeholder && <PlayMark className="top-2 left-2 size-6" />}
      {g.favorite && <Heart className={cn("absolute top-2 right-2 size-4 fill-highlight text-highlight drop-shadow", audio && canHover && "group-focus-within/tile:opacity-0 group-hover/tile:opacity-0")} />}
      {audio ? (
        // A sound keeps its player at the bottom: its words and actions go along the top (on a touch screen, clear of its ⋯).
        <div className={cn("absolute inset-x-0 top-0 flex flex-col gap-1 p-2", canHover ? SHOW_ON_HOVER : "pr-11")}>
          {bar}
          {words}
        </div>
      ) : text ? (
        <div className={cn("absolute inset-x-0 bottom-0 flex flex-col gap-1.5 border-t bg-card p-2", canHover && SHOW_ON_HOVER)}>
          {words}
          {bar}
        </div>
      ) : (
        <div className={cn("absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-gradient-to-t from-black/60 to-transparent p-2 pt-8", canHover && SHOW_ON_HOVER)}>
          {words}
          {bar}
        </div>
      )}
      {tagged && (
        // Above the action bar while it shows, so the tip stays in reach.
        <AiTag className={cn("absolute bottom-2 left-2 z-10", canHover && hot === "bar" && "transition-transform group-focus-within/tile:-translate-y-9.5 group-hover/tile:-translate-y-9.5")} />
      )}
      {!canHover &&
        (hot === "menu" ? (
          <TileActions g={g} index={index} ctx={ctx} opts={feed.runner} menuOnly className={cn("absolute right-2", g.favorite ? "top-8" : "top-2")} />
        ) : (
          <button
            aria-label="More actions"
            onClick={(e) => {
              e.stopPropagation();
              setHot("menu");
            }}
            className={cn("absolute right-2 grid size-8 place-items-center rounded-lg bg-black/45 text-white backdrop-blur", g.favorite ? "top-8" : "top-2")}
          >
            <MoreHorizontal className="size-4" />
          </button>
        ))}
    </div>
  );
});

/**
 * One run in the Grid, its tiles kept together: each result; while it is on its way, a tile for each result asked for
 * (its ring, words and time, as in every view); a run that failed or was stopped, one tile with its reason and its way on.
 */
const GridRun = memo(function GridRun({
  g,
  expect,
  spans,
}: {
  g: Generation;
  /** Results a run on its way will make (keptTiles). */
  expect?: number;
  /** Its tiles' column classes, in order, joined with "|" (gridSpanClasses). */
  spans?: string;
}) {
  const feed = useFeed();
  const enter = useEnterTiles(g.id, g.status === "queued" || g.status === "running", g.createdAt);
  const tiles = runTiles(g, expect);
  const span = spans?.split("|") ?? [];
  const title = userTitle(g);
  // A run waiting for its own GPU or key says where it waits and what helps on its first tile (the rest show progress).
  const waits = g.status === "queued" && !!g.waiting;
  return (
    <>
      {tiles.map((t, i) =>
        t.kind === "result" ? (
          <GridResultTile key={g.outputs[t.index].url} g={g} index={t.index} layered={t.layered} count={tiles.length} span={span[i]} />
        ) : t.kind === "pending" ? (
          <div key={`pending-${t.slot}`} ref={enter(t.slot)} data-gen-id={g.id} role="group" aria-label={title} className={cn(GRID_NOTE, span[i], REVEAL_GROUP)}>
            <PendingTile
              g={g}
              ratio={1}
              fit
              quiet={waits && t.slot > 0}
              head={
                t.slot === 0 ? (
                  <div className="relative bg-gradient-to-b from-background/85 to-transparent p-3 pb-5">
                    <RunHead g={g} />
                  </div>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div key="failed" data-gen-id={g.id} role="group" aria-label={title} className={cn(GRID_NOTE, span[i], REVEAL_GROUP)}>
            <FailedTile g={g} ratio={1} fit head={<RunHead g={g} />} onRetry={() => feed.retry(g)} onReuse={feed.reuse ? () => feed.reuse?.(g) : undefined} />
          </div>
        ),
      )}
    </>
  );
});

/** A press of Run with no answer yet, in the Grid: a tile for each result asked for, first in the grid. */
function MakingTiles({ at, request, pool, spans }: { at: number; request: GenerationRequest; pool: boolean; /** Column classes, as GridRun's. */ spans?: string }) {
  useMakingCard(at);
  const title = request.prompt?.trim() || STAGE_WORDS.sending;
  const span = spans?.split("|") ?? [];
  return (
    <>
      {Array.from({ length: tileCount(request.params?.numOutputs) }, (_, i) => (
        <div key={i} data-making="" aria-busy="true" role="group" aria-label={title} className={cn(GRID_CELL, "*:w-full", span[i])} style={{ "--i": i } as React.CSSProperties}>
          <MakingTile ratio={1} pool={pool} />
          {i === 0 && request.prompt?.trim() && (
            <p aria-hidden title={request.prompt} className="absolute inset-x-0 top-0 line-clamp-2 p-3 text-[12px] leading-snug break-words text-muted-foreground">
              {request.prompt.trim()}
            </p>
          )}
        </div>
      ))}
    </>
  );
}

/** A result in a List row: a small thumbnail that opens it in the viewer, and drags into the composer. */
function ListThumb({ g, index, count, more }: { g: Generation; index: number; count: number; /** Results past the row's last thumbnail. */ more: number }) {
  const feed = useFeed();
  const o = g.outputs[index];
  const arrive = useArrival<HTMLDivElement>(g.id, index);
  return (
    <div
      ref={arrive}
      onClick={(e) => {
        e.stopPropagation();
        feed.open(g, index);
      }}
      draggable={draggableMedia(o, FEED_ORIGIN())}
      onDragStart={(e) => setMediaDrag(e.dataTransfer, o, FEED_ORIGIN())}
      className="relative aspect-square min-w-0 cursor-zoom-in overflow-hidden rounded-lg bg-muted"
    >
      <SmallThumb g={g} output={o} />
      <OpenTarget g={g} index={index} count={count} className="rounded-lg" />
      {o.kind === "video" && !isLayered(g) && <PlayMark className="top-1.5 left-1.5 size-5" />}
      {more > 0 && <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/55 px-1.5 py-0.5 font-mono text-[11px] text-white backdrop-blur">+{more}</span>}
    </div>
  );
}

/** A List row's words: the prompt in two lines at most, then model · mode · time. */
function ListWords({ title, prompt, meta }: { title: string; prompt?: string | null; meta: readonly (string | undefined)[] }) {
  const shown = meta.filter((x, i, all): x is string => !!x && all.indexOf(x) === i);
  return (
    <div className="min-w-0 flex-1">
      <h2 className="line-clamp-2 text-[14px] leading-snug font-medium" title={prompt ?? undefined}>
        {title}
      </h2>
      {/* Each part after a dot; a part that starts a line has its dot cut off at the left edge, so no line starts with one. */}
      <p className="mt-0.5 overflow-hidden text-[12px] text-muted-foreground">
        <span className="-ml-4 flex flex-wrap">
          {shown.map((m, i) => (
            <span key={i} className="min-w-0 truncate before:inline-block before:w-4 before:text-center before:content-['·']">
              {m}
            </span>
          ))}
        </span>
      </p>
    </div>
  );
}

/** The List's row places: stacked on a phone (the results above the words), side by side once there is room. */
const LIST_ROW = "flex scroll-mt-20 flex-col gap-2.5 rounded-xl p-2 @xl:flex-row @xl:items-center @xl:gap-4";

/** A List row's results column: one width in every row (four thumbnails across), so the words line up. */
const LIST_MEDIA = "w-full shrink-0 @xl:w-[21.125rem] @4xl:w-[25.125rem]";

/** A run on its way, or a press of Run, in a List row: as tall as its thumbnails will be, or as its words need. */
const LIST_GOING = "grid min-h-24 @xl:min-h-20 @4xl:min-h-24";

/**
 * One run in the List: up to four small thumbnails (a press opens one in the viewer), its prompt, its model, mode and
 * time, and its buttons. A run on its way, or one that made nothing, shows its tile in the thumbnails' place.
 */
const ListRow = memo(function ListRow({ g }: { g: Generation }) {
  const feed = useFeed();
  const active = g.status === "queued" || g.status === "running";
  const failed = g.status === "failed" || g.status === "canceled";
  const enter = useEnter<HTMLElement>(g.id, active, g.createdAt);
  const { shown, more } = listThumbs(g);
  const first = shown[0];
  // The AI-generated tip, once for the row, beside its words.
  const tagged = !!feed.aiTag && shown.some((i) => g.outputs[i].kind === "image" || g.outputs[i].kind === "video");
  return (
    <section
      ref={enter}
      data-gen-id={g.id}
      onClick={(e) => {
        // A press on one of its buttons, or in a menu it opened, is the button's own.
        if (first === undefined || !e.currentTarget.contains(e.target as Node) || (e.target as Element).closest("button, a")) return;
        feed.open(g, first);
      }}
      className={cn(LIST_ROW, first !== undefined && "cursor-pointer transition-colors hover:bg-accent/60", REVEAL_GROUP)}
    >
      {active ? (
        <div className={cn(LIST_MEDIA, LIST_GOING)}>
          <PendingTile g={g} ratio={5} fit />
        </div>
      ) : failed ? (
        <div className={cn(LIST_MEDIA, "grid min-h-36")}>
          <FailedTile g={g} ratio={4} fit onRetry={() => feed.retry(g)} onReuse={feed.reuse ? () => feed.reuse?.(g) : undefined} />
        </div>
      ) : shown.length ? (
        <div className={cn(LIST_MEDIA, "grid grid-cols-4 gap-1.5")}>
          {shown.map((i, n) => (
            <ListThumb key={g.outputs[i].url} g={g} index={i} count={shown.length + more} more={n === shown.length - 1 ? more : 0} />
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <ListWords title={userTitle(g)} prompt={g.prompt} meta={[g.presetName ?? g.modelName ?? g.modelId, OPERATION_LABELS[g.op], timeAgo(g.createdAt)]} />
        {tagged && <AiTag tone="surface" className="mt-1.5" />}
        {g.favorite && <Heart aria-label="In favorites" className="mt-1 size-4 shrink-0 fill-highlight text-highlight" />}
        <RunActions g={g} compact />
      </div>
    </section>
  );
});

/** A press of Run with no answer yet, in the List: its row, with its card in the thumbnails' place. */
function MakingRow({ at, request, pool }: { at: number; request: GenerationRequest; pool: boolean }) {
  useMakingCard(at);
  const catalog = useOptionalCatalog();
  const model = catalog?.getModel(request.modelId);
  return (
    <section data-making="" aria-busy="true" className={LIST_ROW}>
      <div className={cn(LIST_MEDIA, LIST_GOING)}>
        <MakingTile ratio={5} pool={pool} />
      </div>
      <ListWords title={request.prompt?.trim() || model?.name || STAGE_WORDS.sending} prompt={request.prompt} meta={[model?.name, request.op ? OPERATION_LABELS[request.op] : undefined, "just now"]} />
    </section>
  );
}

/** The next-steps row under the newest result (it follows its result in when that just arrived). */
function NextStepsRow({ g, index }: { g: Generation; index: number }) {
  const row = useFollowRow<HTMLDivElement>(g.id);
  return (
    // Nothing to show (a text result): it takes no room, as before (its margin in the section's spacing cancels out).
    <div ref={row} className="empty:-mt-2.5">
      <NextSteps g={g} index={index} variant="row" max={5} className="pt-1" />
    </div>
  );
}

/**
 * The Grid and the List: "Keep going with this …" once, above the results, for the newest finished result, with its
 * thumbnail (a press opens it in the viewer). Nothing when that result has nowhere to go (a text result).
 */
function KeepGoingRow({ g, index }: { g: Generation; index: number }) {
  const feed = useFeed();
  const row = useFollowRow<HTMLDivElement>(g.id, "compact");
  return (
    <div ref={row} className="mb-4 flex items-center gap-3 [&:not(:has([role=group]))]:hidden">
      <div className="relative size-14 shrink-0 overflow-hidden rounded-lg bg-muted @xl:size-16">
        <SmallThumb g={g} output={g.outputs[index]} />
        <button
          type="button"
          aria-label={`Open “${userTitle(g)}”`}
          onClick={() => feed.open(g, index)}
          className="absolute inset-0 cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        />
      </div>
      <NextSteps g={g} index={index} variant="row" max={5} className="flex-1" />
    </div>
  );
}

/** The most tiles each run on its way has shown in the Grid: it keeps them until its results land. */
const shownTiles = new Map<string, number>();

/**
 * The Grid's layout for this draw: how many tiles each run on its way keeps (never fewer than it has shown), and each
 * tile's column classes, for the presses of Run first and then for each run (joined with "|", in its tiles' order).
 */
function gridLayout(presses: readonly { request: GenerationRequest }[], items: readonly Generation[]) {
  const expect = new Map<string, number>();
  for (const g of items) {
    if (g.status === "queued" || g.status === "running") {
      const n = keptTiles(g, items, shownTiles.get(g.id));
      shownTiles.set(g.id, n);
      expect.set(g.id, n);
    } else shownTiles.delete(g.id);
  }
  const counts = presses.map((m) => tileCount(m.request.params?.numOutputs));
  const tiles = items.map((g) => runTiles(g, expect.get(g.id)));
  const classes = gridSpanClasses([...counts.flatMap((n) => Array<boolean>(n).fill(false)), ...tiles.flatMap((t) => t.map(wideTile))]);
  let at = 0;
  const take = (n: number) => {
    const out = classes.slice(at, at + n).join("|");
    at += n;
    return out;
  };
  const press = counts.map(take);
  return { expect, press, run: new Map(items.map((g, i) => [g.id, take(tiles[i].length)])) };
}

export function Feed({
  items,
  onReuse,
  empty,
  features,
  view: fixedView,
  heading,
}: {
  items: Generation[];
  onReuse?: (g: Generation) => void;
  empty?: React.ReactNode;
  /** The studio features this feed lists: a press of Run elsewhere on the page shows its card only in its own feed. */
  features?: readonly string[];
  /** Always this view, with no switch. Without it the person picks Grid, List or Large (the pick is kept in this browser). */
  view?: ResultsView;
  /** The results' heading: the switch sits on its line where there is room. */
  heading?: React.ReactNode;
}) {
  const [picked, setView] = useResultsView();
  // The switch shows a pick at once; the results follow it when they can (a few quick arrow presses draw the last one).
  const view = useDeferredValue(fixedView ?? picked);
  const [open, setOpen] = useState<{ id: string; index: number } | null>(null);
  const create = useCreateGeneration();
  const presses = useMakingRuns();
  const making = shownMaking(presses, items, features);
  // A press of Run: its card is at the top of the feed (the press's own, or its run's once made), so the feed brings it
  // into view when it is out of sight (scrolled down into older runs).
  const top = useRef<HTMLDivElement>(null);
  const sent = presses.length ? presses[presses.length - 1].at : 0;
  useEffect(() => {
    if (!sent) return;
    const el = top.current?.firstElementChild;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top >= 56 && r.top <= window.innerHeight * 0.5) return;
    el.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [sent]);
  // Hosted runs: Retry sends a run to the place it ran (read through a ref: the feed's callbacks stay the same).
  const hosted = !!useStatus().data?.viewer?.hosted;
  const hostedRef = useRef(hosted);
  // Fuobe Soul results get their look's grade and overlay here, once.
  useSoulFinish(items);
  // Groups get stable callbacks that read the latest props through refs.
  const createRef = useRef(create);
  const reuseRef = useRef(onReuse);
  useEffect(() => {
    createRef.current = create;
    reuseRef.current = onReuse;
    hostedRef.current = hosted;
  });
  const hasReuse = !!onReuse;
  const aiTag = useAiTag();
  const openAt = useCallback((g: Generation, index: number) => setOpen({ id: g.id, index }), []);
  // The arrows between results are listed under ? while there are results to move between.
  useShortcuts(items.some((g) => g.status === "succeeded") ? RESULTS_SHORTCUTS : undefined);
  // Run again (or Retry) pressed twice in a moment for one result sends it once: a double press is never two runs.
  const pressed = useRef(new Map<string, number>());
  const retry = useCallback((g: Generation) => {
    const now = Date.now();
    const at = pressed.current.get(g.id);
    if (at !== undefined && sameRunSoon({ print: g.id, at }, g.id, now)) {
      toast("Already running it again", { id: "run-again", duration: 1500 });
      return false;
    }
    pressed.current.set(g.id, now);
    createRef.current.mutate(retryRequest(g, hostedRef.current), {
      onError: (e) => {
        pressed.current.delete(g.id);
        toastError(e);
      },
    });
    return true;
  }, []);
  const api = useMemo<FeedApi>(
    () => ({
      open: openAt,
      retry,
      reuse: hasReuse ? (g) => reuseRef.current?.(g) : undefined,
      runner: { onOpen: openAt, onReuse: hasReuse ? (g) => reuseRef.current?.(g) : undefined, onRunAgain: retry },
      ...(aiTag && { aiTag }),
    }),
    [openAt, retry, hasReuse, aiTag],
  );
  // Runs being made now (Run pressed, no answer yet): newest first, above the runs already made.
  const pressing = [...making].reverse();
  // The Grid: the tiles each run on its way keeps, and every tile's columns.
  const grid = view === "grid" ? gridLayout(pressing, items) : null;
  const makingGroups = pressing.map((m, i) => {
    const key = `making-${m.at}-${i}`;
    const pool = goesToPool(m.request);
    if (view === "grid") return <MakingTiles key={key} at={m.at} request={m.request} pool={pool} spans={grid?.press[i]} />;
    if (view === "list") return <MakingRow key={key} at={m.at} request={m.request} pool={pool} />;
    return <MakingGroup key={key} at={m.at} request={m.request} pool={pool} />;
  });
  // The switch, at the top right of the results (none for a feed that keeps one view), on the heading's line.
  const switcher =
    fixedView && !heading ? null : fixedView ? (
      <div className="mb-3">{heading}</div>
    ) : (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {heading}
        <ResultsViewSwitch value={picked} onChange={setView} className="ml-auto" />
      </div>
    );
  // Each view's frame: its runs (and the presses before them) are its direct children, as the arrow keys read them.
  const frame = (children: React.ReactNode) =>
    view === "large" ? (
      <div ref={top} data-feed="" className="space-y-9">
        {children}
      </div>
    ) : (
      <div className="@container">
        <div ref={top} data-feed={view} className={view === "grid" ? GRID_COLS : "space-y-1"}>
          {children}
        </div>
      </div>
    );
  // Grid and List: where the newest finished result can go next, once, above the results (Large has it under it).
  const keep = view === "large" ? null : keepGoingPick(items);
  // Before any result has finished, the top run on its way keeps the row's room (its height when last shown on this
  // page), so the row lands without pushing the results down (as Large keeps room under its run).
  const going = making.length > 0 || items[0]?.status === "queued" || items[0]?.status === "running";
  const room = view !== "large" && !keep && going ? reservedRowHeight("compact") : 0;
  const withSwitch = (body: React.ReactElement) =>
    switcher || keep || room > 0 ? (
      <>
        {switcher}
        {keep ? <KeepGoingRow key={`${keep.g.id}-${keep.index}`} g={keep.g} index={keep.index} /> : room > 0 ? <div aria-hidden className="mb-4" style={{ height: room }} /> : null}
        {body}
      </>
    ) : (
      body
    );
  if (!items.length)
    return makingGroups.length ? (
      withSwitch(frame(makingGroups))
    ) : heading ? (
      <>
        <div className="mb-3">{heading}</div>
        {empty}
      </>
    ) : (
      <>{empty}</>
    );
  // The feed is newest first: the next steps go under the first finished result.
  const newest = items.find((g) => g.status === "succeeded")?.id;
  const flat = items.flatMap((g) => (g.status === "succeeded" ? (isLayered(g) ? [{ g, i: 0 }] : shownOutputs(g).map((i) => ({ g, i }))) : []));
  const pos = open ? flat.findIndex((f) => f.g.id === open.id && (f.i === open.index || isLayered(f.g))) : -1;
  return (
    <FeedCtx.Provider value={api}>
      {withSwitch(
        frame(
          <>
            {makingGroups}
            {view === "grid"
              ? items.map((g) => <GridRun key={g.id} g={g} expect={grid?.expect.get(g.id)} spans={grid?.run.get(g.id)} />)
              : view === "list"
                ? items.map((g) => <ListRow key={g.id} g={g} />)
                : items.map((g, i) => <GenerationGroup key={g.id} g={g} newest={g.id === newest} first={i === 0} />)}
          </>,
        ),
      )}
      {open && pos >= 0 && (
        <Viewer
          generation={flat[pos].g}
          index={isLayered(flat[pos].g) ? open.index : flat[pos].i}
          onIndex={(index) => setOpen({ id: flat[pos].g.id, index })}
          onClose={() => setOpen(null)}
          onPrev={pos > 0 ? () => setOpen({ id: flat[pos - 1].g.id, index: flat[pos - 1].i }) : undefined}
          onNext={pos < flat.length - 1 ? () => setOpen({ id: flat[pos + 1].g.id, index: flat[pos + 1].i }) : undefined}
          position={{ at: pos + 1, of: flat.length }}
          onReuse={onReuse}
          onRunAgain={retry}
        />
      )}
    </FeedCtx.Provider>
  );
}
