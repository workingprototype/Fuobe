"use client";

import { ChevronLeft, ChevronRight, Copy, Sparkles } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copyWithToast } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

/**
 * "Recreate in your Fuobe": opens the studio that makes this kind of piece with the prompt filled in (`href`, from
 * recreateHref), with Copy prompt beside it. A piece no studio makes from words alone copies the prompt instead.
 */
export function RecreateButton({ prompt, model, title, href, className }: { prompt: string; model: string; title: string; href?: string; className?: string }) {
  const copy = () => void copyWithToast(prompt, href ? "Prompt copied" : `Prompt copied: paste it into a Fuobe studio with ${model}`);
  if (!href) {
    return (
      <Button size="sm" className={cn("rounded-full", className)} onClick={copy} aria-label={`Recreate in your Fuobe: copy the prompt (made with ${model})`}>
        <Copy /> Recreate in your Fuobe
      </Button>
    );
  }
  return (
    <>
      <Button asChild size="sm" className={cn("rounded-full pointer-coarse:h-11", className)}>
        <Link href={href} prefetch={false} aria-label={`Recreate in your Fuobe: open the studio with this prompt (made with ${model})`}>
          <Sparkles /> Recreate in your Fuobe
        </Link>
      </Button>
      <Button variant="outline" size="sm" className="rounded-full pointer-coarse:h-11" onClick={copy} aria-label={`Copy prompt for ${title} (made with ${model})`}>
        <Copy /> Copy prompt
      </Button>
    </>
  );
}

/**
 * Slides in a scroll-snap track: swipe, scroll, the arrow buttons or the arrow keys; "3 / 8" says
 * where you are (and is read out when it changes). Opens on `start` (the cover's slide).
 */
export function Carousel({ count, labels, start = 0, children }: { count: number; labels: string[]; start?: number; children: React.ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(start);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    if (start > 0) el.scrollLeft = start * el.clientWidth;
    const onScroll = () => setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [start]);
  const go = useCallback(
    (i: number) => {
      const el = track.current;
      if (!el) return;
      const next = Math.max(0, Math.min(count - 1, i));
      el.scrollTo({ left: next * el.clientWidth, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      setAt(next);
    },
    [count],
  );
  return (
    <section aria-roledescription="carousel" aria-label="Pieces" className="min-w-0">
      <div
        ref={track}
        tabIndex={0}
        aria-label="Slides: use the arrow keys"
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            go(at + (e.key === "ArrowRight" ? 1 : -1));
          }
        }}
        className="scrollbar-none flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </div>
      {count > 1 && (
        <div className="mt-3 flex items-center justify-center gap-3">
          <Button variant="outline" size="icon" className="rounded-full" onClick={() => go(at - 1)} disabled={at <= 0} aria-label="Previous">
            <ChevronLeft />
          </Button>
          <p className="min-w-16 text-center font-mono text-[12px] text-muted-foreground tabular-nums" aria-live="polite" aria-atomic="true">
            <span aria-hidden>
              {at + 1} / {count}
            </span>
            <span className="sr-only">
              {labels[at] ? `${labels[at]}, ` : ""}
              {at + 1} of {count}
            </span>
          </p>
          <Button variant="outline" size="icon" className="rounded-full" onClick={() => go(at + 1)} disabled={at >= count - 1} aria-label="Next">
            <ChevronRight />
          </Button>
        </div>
      )}
    </section>
  );
}
