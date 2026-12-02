"use client";

import { Columns2, Gauge, ImageDown, ImagePlus, SkipForward, StepBack, StepForward } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Generation, OutputFile } from "@/lib/catalog/types";
import { downloadName } from "@/lib/library";
import { continueFromFrameHref, frameHandOffs } from "@/lib/output-actions";
import { toastError } from "@/lib/refusals";
import { postFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { drawFrame, frameFileName, frameRate, grabFrameAt, nextSpeed, SPEEDS, speedLabel, stepTime } from "@/lib/video-frame";
import { VideoCompare } from "./video-compare";

/** What the viewer's keys reach in a ViewerVideo: , and . step a frame, < and > change the speed. */
export interface VideoApi {
  step: (dir: 1 | -1) => void;
  speed: (dir: 1 | -1) => void;
}

const TOOL =
  "inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-white/10 px-2 text-[12px] font-medium text-white transition-colors outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white data-[state=open]:bg-white/20 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11";

/** A frame the browser can't read (a clip from another site): said plainly, with the way that still works. */
function frameError(e: unknown): void {
  if ((e as { name?: string } | null)?.name === "SecurityError") return void toast.error("This clip’s frames can’t be read here — download the clip to take a frame from it");
  toastError(e, "Couldn’t take that frame");
}

/**
 * A clip in the viewer with its frame tools under it: a frame back or on (paused), the playback speed, Use this frame
 * (save it as a PNG, or hand it to Edit, Animate, Upscale or the Image studio, uploaded first), Continue from last frame
 * (the Video studio with the clip's last frame as its start picture) and, for a run made from a clip, Compare.
 */
export function ViewerVideo({
  g,
  o,
  index,
  source,
  sourceStart = 0,
  comparing,
  onCompare,
  onFailed,
  onLeave,
  apiRef,
}: {
  g: Generation;
  o: OutputFile;
  index: number;
  /** The clip the run started from: Compare shows the two side by side. */
  source?: string;
  /** Where in the source clip this one starts (seconds). */
  sourceStart?: number;
  comparing: boolean;
  onCompare: () => void;
  onFailed: () => void;
  /** A hand-off is on its way: the viewer closes. */
  onLeave: () => void;
  apiRef?: RefObject<VideoApi | null>;
}) {
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  // The clip's shape (width / height), once it has loaded: Compare keeps its box to it.
  const [ratio, setRatio] = useState<number | undefined>(() => (o.width && o.height ? o.width / o.height : undefined));
  const fps = frameRate(g.request.params);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed, comparing]);

  const step = (dir: 1 | -1) => {
    const v = video.current;
    if (!v) return;
    v.pause();
    v.currentTime = stepTime(v.currentTime, dir, fps, v.duration);
  };
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = { step, speed: (dir) => setSpeed((s) => nextSpeed(s, dir)) };
    return () => {
      apiRef.current = null;
    };
  });

  const name = downloadName(g, o, index);
  const saveFrame = async () => {
    const v = video.current;
    if (!v) return;
    try {
      const blob = await drawFrame(v);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = frameFileName(name, v.currentTime);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("Frame saved", { duration: 1500 });
    } catch (e) {
      frameError(e);
    }
  };
  /** Takes a frame (the one showing, or the last), uploads it as the composer uploads a pasted picture, then opens `to`. */
  const handOff = async (which: "now" | "last", to: (url: string) => string) => {
    const v = video.current;
    if (busy || (which === "now" && !v)) return;
    setBusy(true);
    const id = toast.loading(which === "last" ? "Taking the last frame" : "Taking this frame");
    try {
      const t = which === "now" && v ? v.currentTime : NaN;
      const blob = which === "now" && v ? await drawFrame(v) : await grabFrameAt(o.url, "last");
      const asset = await postFile(new File([blob], frameFileName(name, Number.isFinite(t) ? t : v?.duration ?? 0), { type: "image/png" }));
      toast.dismiss(id);
      router.push(to(asset.url));
      onLeave();
    } catch (e) {
      toast.dismiss(id);
      frameError(e);
    } finally {
      setBusy(false);
    }
  };

  const tip = (label: string, keys: string, node: React.ReactElement) => (
    <Tooltip>
      <TooltipTrigger asChild>{node}</TooltipTrigger>
      <TooltipContent>
        {label} <span className="opacity-70">{keys}</span>
      </TooltipContent>
    </Tooltip>
  );
  const picks = frameHandOffs("");

  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col items-center justify-center gap-2 pb-2">
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        {comparing && source ? (
          <div className="w-full max-w-4xl px-3" style={ratio ? { width: `min(100%, calc(56vh * ${ratio}))`, maxWidth: "none" } : undefined}>
            <VideoCompare before={source} after={o.url} start={sourceStart} ratio={ratio} />
          </div>
        ) : (
          <video ref={video} key={o.url} src={o.url} controls autoPlay loop playsInline onError={onFailed} onLoadedMetadata={(e) => e.currentTarget.videoHeight && setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)} className="max-h-full max-w-full" />
        )}
      </div>
      <div role="toolbar" aria-label="Frame tools" className="@container flex w-full max-w-full shrink-0 flex-wrap items-center justify-center gap-1 px-3">
        {!comparing && (
          <>
            {tip(
              "Back one frame",
              ",",
              <button type="button" aria-label="Back one frame" onClick={() => step(-1)} className={TOOL}>
                <StepBack className="size-4" />
              </button>,
            )}
            {tip(
              "On one frame",
              ".",
              <button type="button" aria-label="On one frame" onClick={() => step(1)} className={TOOL}>
                <StepForward className="size-4" />
              </button>,
            )}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`Playback speed: ${speedLabel(speed)}`} className={cn(TOOL, "px-2.5 tabular-nums")}>
                  <Gauge className="size-4" /> {speedLabel(speed)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={12} className="min-w-32">
                <DropdownMenuLabel className="text-[12px] text-muted-foreground">Speed</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={String(speed)} onValueChange={(v) => setSpeed(Number(v))}>
                  {SPEEDS.map((s) => (
                    <DropdownMenuRadioItem key={s} value={String(s)}>
                      {speedLabel(s)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Use this frame" disabled={busy} className={cn(TOOL, "px-2.5 disabled:opacity-60")}>
                  <ImagePlus className="size-4" /> <span className="hidden @min-[30rem]:inline">Use this frame</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" collisionPadding={12} className="min-w-48">
                <DropdownMenuItem onSelect={() => void saveFrame()}>
                  <ImageDown /> Save this frame
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {picks.map((p) => (
                  <DropdownMenuItem key={p.id} onSelect={() => void handOff("now", (url) => frameHandOffs(url).find((x) => x.id === p.id)!.href!)}>
                    <ImagePlus /> {p.id === "reference" ? p.label : `${p.label} this frame`}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <button type="button" aria-label="Continue from last frame" disabled={busy} onClick={() => void handOff("last", continueFromFrameHref)} className={cn(TOOL, "px-2.5 disabled:opacity-60")}>
              <SkipForward className="size-4" /> <span className="hidden @min-[30rem]:inline">Continue from last frame</span>
            </button>
          </>
        )}
        {source && (
          <button type="button" aria-pressed={comparing} onClick={onCompare} className={cn(TOOL, "px-2.5", comparing && "bg-white text-black hover:bg-white/90")}>
            <Columns2 className="size-4" /> {comparing ? "Hide original" : "Compare"}
          </button>
        )}
      </div>
    </div>
  );
}
