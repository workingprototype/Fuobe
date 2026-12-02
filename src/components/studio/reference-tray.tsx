"use client";

import { ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { h3ReferenceLabels } from "@/lib/h3-references";
import { cn } from "@/lib/utils";
import { MediaSlot, SlotPreview, type SlotValue } from "./media-slot";

type List = "refClips" | "refAudios";

/** Seconds of each clip, read from its preview (its header, in the browser) before anything runs. */
export function useMediaSeconds(values: SlotValue[]): (number | undefined)[] {
  const [seconds, setSeconds] = useState<Record<string, number>>({});
  const keys = values.map((v) => v.preview).join("\n");
  useEffect(() => {
    const els: HTMLMediaElement[] = [];
    for (const v of values) {
      if (!v.preview || seconds[v.preview] !== undefined) continue;
      const el = document.createElement(v.kind === "audio" ? "audio" : "video");
      el.preload = "metadata";
      el.muted = true;
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration)) setSeconds((s) => ({ ...s, [v.preview]: el.duration }));
      };
      el.src = v.preview;
      els.push(el);
    }
    return () => {
      for (const el of els) {
        el.onloadedmetadata = null;
        el.removeAttribute("src");
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by the previews, not the array's identity
  }, [keys]);
  return values.map((v) => seconds[v.preview]);
}

/**
 * Move a reference one place earlier or later (the prompt names them by their place: Image 1, Clip 2). The focus stays on
 * the moved one's button, so a keyboard can keep moving it.
 */
export function MoveButtons({ id, index, count, label, onMove, className }: { id: string; index: number; count: number; label: string; onMove: (from: number, to: number) => void; className?: string }) {
  if (count < 2) return null;
  const move = (to: number, side: "left" | "right") => {
    onMove(index, to);
    requestAnimationFrame(() => {
      const tile = document.querySelector(`[data-move-id="${CSS.escape(id)}"]`);
      (tile?.querySelector<HTMLButtonElement>(`[data-move="${side}"]`) ?? tile?.querySelector<HTMLButtonElement>("[data-move]"))?.focus();
    });
  };
  // Mouse and keyboard: small arrows on the tile. Touch screens tap the tile instead (TapToMove) and move it with MoveBar.
  const button = "absolute grid size-[18px] place-items-center rounded-full bg-foreground/80 text-background outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:hidden";
  return (
    <>
      {index > 0 && (
        <button type="button" data-move="left" onClick={() => move(index - 1, "left")} className={cn(button, "left-0.5", className)} aria-label={`Move ${label} left`}>
          <ChevronLeft className="size-3" />
        </button>
      )}
      {index < count - 1 && (
        <button type="button" data-move="right" onClick={() => move(index + 1, "right")} className={cn(button, "right-0.5", className)} aria-label={`Move ${label} right`}>
          <ChevronRight className="size-3" />
        </button>
      )}
    </>
  );
}

/** Touch screens: the whole tile picks it for moving (MoveBar under the tiles), under its remove button. */
export function TapToMove({ label, selected, onSelect }: { label: string; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Move ${label}`}
      aria-pressed={selected}
      onClick={onSelect}
      className="absolute inset-0 hidden rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [@media(pointer:coarse)]:block"
    />
  );
}

/** Touch screens: the tile picked for moving, with full-size Move left and Move right, under the tiles. */
export function MoveBar({ label, index, count, onMove, onDone }: { label: string; index: number; count: number; onMove: (from: number, to: number) => void; onDone: () => void }) {
  const chip = "inline-flex min-h-11 items-center gap-1 rounded-full bg-secondary px-3 text-[12px] font-medium text-secondary-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50";
  return (
    <div role="group" aria-label={`Move ${label}`} data-move-bar className="flex flex-wrap items-center gap-1.5 px-2 pb-2">
      <span className="mr-1 text-[12px] font-medium text-muted-foreground first-letter:uppercase">{label}</span>
      <button type="button" disabled={index <= 0} onClick={() => onMove(index, index - 1)} className={chip}>
        <ChevronLeft className="size-3.5" /> Move left
      </button>
      <button type="button" disabled={index >= count - 1} onClick={() => onMove(index, index + 1)} className={chip}>
        Move right <ChevronRight className="size-3.5" />
      </button>
      <button type="button" onClick={onDone} className={cn(chip, "bg-transparent")}>
        Done
      </button>
    </div>
  );
}

function Tile({
  value,
  label,
  onRemove,
  index,
  count,
  onMove,
  selected = false,
  onSelect,
}: {
  value: SlotValue;
  label: string;
  onRemove: () => void;
  index: number;
  count: number;
  onMove?: (from: number, to: number) => void;
  selected?: boolean;
  onSelect?: () => void;
}) {
  return (
    <div data-move-id={value.id ?? value.ref} className={cn("relative size-14 shrink-0 overflow-hidden rounded-xl border bg-muted", selected && "border-primary ring-2 ring-primary")}>
      <SlotPreview value={value} />
      <span className="absolute inset-x-0 bottom-0 truncate bg-background/80 px-1 text-center text-[10px] font-medium">{label}</span>
      {onMove && <MoveButtons id={value.id ?? value.ref} index={index} count={count} label={label} onMove={onMove} className="bottom-[15px]" />}
      {onSelect && count > 1 && <TapToMove label={label} selected={selected} onSelect={onSelect} />}
      {value.uploading && (
        <div className="absolute inset-0 grid place-items-center bg-background/60" role="status" aria-label="Uploading">
          <Loader2 className="size-4 animate-spin" />
        </div>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="absolute top-0.5 right-0.5 grid size-5 place-items-center rounded-full bg-foreground/80 text-background"
        aria-label={`Remove ${label}`}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/**
 * References mode's clips and voice or music clips (MiniMax H3 on your GPU, Pika H3 Flex): tiles in order, named as the
 * prompt can cite them (Clip 1, Voice 1), and an "add" tile for each kind while there is room.
 */
export function ReferenceTiles({
  clips,
  audios,
  images,
  limits,
  onFile,
  onPick,
  onRemove,
  onMove,
  selected,
  onSelect,
}: {
  clips: SlotValue[];
  audios: SlotValue[];
  images: number;
  limits: { videos: number; audios: number };
  onFile: (list: List, f: File, max: number) => void;
  onPick: (list: List, v: SlotValue, max: number) => void;
  onRemove: (list: List, v: SlotValue) => void;
  /** Reorder a list (the prompt cites them by their place). */
  onMove?: (list: List, from: number, to: number) => void;
  /** Touch screens: the tile picked for moving (its id), and a tap on one. */
  selected?: string;
  onSelect?: (list: List, id: string) => void;
}) {
  const labels = h3ReferenceLabels({ images, videos: clips.length, audios: audios.length }).slice(images);
  return (
    <>
      {clips.map((v, i) => (
        <Tile key={v.id ?? v.ref} value={v} label={labels[i]} onRemove={() => onRemove("refClips", v)} index={i} count={clips.length} onMove={onMove && ((from, to) => onMove("refClips", from, to))} selected={selected === (v.id ?? v.ref)} onSelect={onSelect && (() => onSelect("refClips", v.id ?? v.ref))} />
      ))}
      {limits.videos > clips.length && <MediaSlot slotKey="refClips" label="Add clip" kind="video" value={null} onFile={(f) => onFile("refClips", f, limits.videos)} onChange={(v) => v && onPick("refClips", v, limits.videos)} />}
      {audios.map((v, i) => (
        <Tile
          key={v.id ?? v.ref}
          value={v}
          label={labels[clips.length + i]}
          onRemove={() => onRemove("refAudios", v)}
          index={i}
          count={audios.length}
          onMove={onMove && ((from, to) => onMove("refAudios", from, to))}
          selected={selected === (v.id ?? v.ref)}
          onSelect={onSelect && (() => onSelect("refAudios", v.id ?? v.ref))}
        />
      ))}
      {limits.audios > audios.length && <MediaSlot slotKey="refAudios" label="Add voice" kind="audio" value={null} onFile={(f) => onFile("refAudios", f, limits.audios)} onChange={(v) => v && onPick("refAudios", v, limits.audios)} />}
    </>
  );
}

/** The order the prompt cites the references in, and what to fix before a run (Pika's limits). */
export function ReferenceOrder({ images, clips, audios, problem }: { images: number; clips: number; audios: number; problem: string | null }) {
  const labels = h3ReferenceLabels({ images, videos: clips, audios });
  if (!labels.length && !problem) return null;
  return (
    <p className="px-2 pb-1.5 text-[12px] text-muted-foreground" aria-live="polite">
      {problem ? (
        <span className="text-destructive">{problem}</span>
      ) : (
        <>
          References in order: <span className="font-medium text-foreground">{labels.join(", ")}</span>. Name them in your prompt, e.g. “the woman in Image 1 speaks
          with Voice 1”.
        </>
      )}
    </p>
  );
}
