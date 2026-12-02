"use client";

import { MoveHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fitBox, type Size } from "@/lib/zoom";
import { cn } from "@/lib/utils";

/**
 * Before/after slider: drag (or use ← →) to reveal the original under the result. Both pictures sit in one box of the
 * result's shape, so the split falls at the same place on both; an original of another shape (Reframe) sits centred in
 * it. `fill`: the box is fitted to the space the parent gives (the viewer), measured, instead of the result's own size.
 */
export function CompareSlider({ before, after, alt, fill }: { before: string; after: string; alt?: string; fill?: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(50);
  const [natural, setNatural] = useState<Size | null>(null);
  const [room, setRoom] = useState<Size | null>(null);
  useEffect(() => {
    const el = outer.current;
    if (!fill || !el) return;
    const ro = new ResizeObserver(([e]) => setRoom({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fill]);
  const move = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  };
  const fitted = fill && natural && room ? fitBox(natural, room) : null;
  const slider = (
    <div
      ref={box}
      className={cn("relative touch-none select-none", !fill && "max-h-full max-w-full")}
      style={fill ? { width: fitted?.width ?? 0, height: fitted?.height ?? 0 } : undefined}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        move(e.clientX);
      }}
      onPointerMove={(e) => e.buttons && move(e.clientX)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={after}
        alt={alt ?? ""}
        className={fill ? "absolute inset-0 size-full object-contain" : "block max-h-[min(92vh,900px)] max-w-full object-contain"}
        draggable={false}
        onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={before}
        alt="Original"
        className="absolute inset-0 size-full object-contain"
        style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
        draggable={false}
      />
      <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,.5)]" style={{ left: `${pos}%` }}>
        <span className="absolute top-1/2 left-1/2 grid size-9 -translate-1/2 place-items-center rounded-full bg-white text-black shadow-normal">
          <MoveHorizontal className="size-4" />
        </span>
      </div>
      <span className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/50 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">Before</span>
      <span className="pointer-events-none absolute top-3 right-3 rounded-full bg-black/50 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">After</span>
      <input
        type="range"
        min={0}
        max={100}
        value={pos}
        onChange={(e) => setPos(Number(e.target.value))}
        className="sr-only"
        aria-label="Compare before and after"
      />
    </div>
  );
  if (!fill) return slider;
  return (
    <div ref={outer} className="flex size-full min-h-0 min-w-0 items-center justify-center">
      {slider}
    </div>
  );
}
