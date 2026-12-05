"use client";

import { ChevronLeft, ChevronRight, Copy, Link2, Share2, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { listPlace } from "@/components/studio/use-list-viewer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { copyWithToast } from "@/lib/clipboard";
import { shareLink, useCanShareSheet } from "@/lib/share-sheet";
import { swipeAxis, swipeFollow, swipeOutcome } from "@/lib/swipe";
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

/** A visitor passes the page on: Copy link, and Share where the browser has a share sheet (phones). */
export function PassItOn({ title, className }: { title: string; className?: string }) {
  const sheet = useCanShareSheet();
  const pill = "rounded-full pointer-coarse:h-11 pointer-coarse:px-3.5";
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      <Button variant="outline" size="sm" className={pill} onClick={() => void copyWithToast(window.location.href, "Link copied")}>
        <Link2 /> Copy link
      </Button>
      {sheet && (
        <Button variant="outline" size="sm" className={pill} onClick={() => void shareLink({ title, url: window.location.href })}>
          <Share2 /> Share
        </Button>
      )}
    </div>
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

/** The page's picture buttons (rendered by the server page, app/s/share-page.tsx, with data-picture). */
const PICTURE = "button[data-picture]";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The page's pictures full screen: a tap on one (a button[data-picture] inside) opens it at its largest. The
 * arrows, the arrow keys and a swipe move between the page's pictures, "3 / 12" says where you are, a quick swipe down,
 * Esc or Close leave, and the focus goes back to the picture you were on.
 */
export function ShareLightbox({ className, children }: { className?: string; children: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLButtonElement[]>([]);
  const [pics, setPics] = useState<{ src: string; alt: string }[]>([]);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const place = listPlace(at, pics.length);
  const pic = pics[at];

  const onClick = (e: React.MouseEvent) => {
    const b = (e.target as Element).closest<HTMLButtonElement>(PICTURE);
    const box = root.current;
    if (!b || !box?.contains(b)) return;
    const all = [...box.querySelectorAll<HTMLButtonElement>(PICTURE)];
    buttons.current = all;
    setPics(
      all.map((x) => {
        const img = x.querySelector("img");
        return { src: img?.getAttribute("src") ?? "", alt: img?.alt ?? "" };
      }),
    );
    setAt(Math.max(0, all.indexOf(b)));
    setOpen(true);
  };
  const go = (i: number | null) => {
    if (i !== null) setAt(i);
  };

  // The pictures either side load while this one is looked at.
  const prev = place?.prev ?? null;
  const next = place?.next ?? null;
  useEffect(() => {
    if (!open) return;
    for (const i of [prev, next]) if (i !== null && pics[i]?.src) new Image().src = pics[i].src;
  }, [open, prev, next, pics]);

  // One finger on a touch screen (lib/swipe.ts): sideways the picture follows it and moves on, a quick swipe down closes.
  const slide = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number; t: number; axis: "x" | "y" | null } | null>(null);
  const follow = (dx: number, ease: boolean) => {
    const el = slide.current;
    if (!el) return;
    el.style.transition = ease && !dx && el.style.transform && !reducedMotion() ? "transform 150ms ease-out" : "";
    el.style.transform = dx ? `translateX(${dx}px)` : "";
  };
  const endSwipe = (ease: boolean) => {
    swipe.current = null;
    follow(0, ease);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === "mouse") return;
    // A second finger: a pinch, not a swipe.
    if (swipe.current) return endSwipe(true);
    if (!e.isPrimary || (e.target as Element).closest("button")) return;
    swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), axis: null };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const s = swipe.current;
    if (!s || e.pointerId !== s.id || !place) return;
    const dx = e.clientX - s.x;
    s.axis ??= swipeAxis(dx, e.clientY - s.y);
    // Under reduced motion the picture stays put until the swipe lands.
    if (s.axis === "x" && !reducedMotion()) follow(swipeFollow(dx, place.prev !== null, place.next !== null), false);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const s = swipe.current;
    if (!s || e.pointerId !== s.id || !place) return;
    swipe.current = null;
    const to = swipeOutcome({ dx: e.clientX - s.x, dy: e.clientY - s.y, ms: Date.now() - s.t, zoomed: false, hasPrev: place.prev !== null, hasNext: place.next !== null });
    if (to === "next" || to === "prev") {
      follow(0, false);
      go(to === "next" ? place.next : place.prev);
      return;
    }
    follow(0, true);
    if (to === "close") setOpen(false);
  };

  const navButton = "grid size-11 shrink-0 place-items-center rounded-full text-white/90 outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/70 aria-disabled:opacity-35 aria-disabled:hover:bg-transparent";
  return (
    <>
      <div ref={root} className={className} onClick={onClick}>
        {children}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          aria-describedby="share-lightbox-hint"
          onKeyDown={(e) => {
            if (!place) return;
            const to = e.key === "ArrowLeft" ? place.prev : e.key === "ArrowRight" ? place.next : e.key === "Home" ? 0 : e.key === "End" ? place.of - 1 : undefined;
            if (to === undefined) return;
            e.preventDefault();
            go(to);
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            buttons.current[at]?.focus();
          }}
          className="flex h-[100svh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none bg-media p-0 text-white ring-0 sm:max-w-none"
        >
          <DialogTitle className="sr-only">{pic?.alt || "Picture"}</DialogTitle>
          <DialogDescription id="share-lightbox-hint" className="sr-only">
            {place && place.of > 1 ? `Picture ${place.at} of ${place.of}. The arrow keys move between the pictures.` : "The picture at full size."}
          </DialogDescription>
          <div className="flex shrink-0 items-center justify-between gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <span aria-hidden className="pl-2.5 font-mono text-[12px] text-white/75 tabular-nums">
              {place && place.of > 1 ? `${place.at} / ${place.of}` : ""}
            </span>
            <DialogClose className={navButton} aria-label="Close">
              <X className="size-5" />
            </DialogClose>
          </div>
          <div className="relative flex min-h-0 flex-1 touch-pinch-zoom items-center justify-center overflow-hidden" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => endSwipe(true)}>
            <div ref={slide} className="flex size-full min-h-0 min-w-0 items-center justify-center px-2 py-1 sm:px-6">
              {pic && (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={pic.src} src={pic.src} alt={pic.alt} draggable={false} className="max-h-full max-w-full object-contain select-none" />
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {place && place.of > 1 ? (
              <button type="button" onClick={() => go(place.prev)} aria-disabled={place.prev === null} aria-label="Previous picture" className={navButton}>
                <ChevronLeft className="size-5" />
              </button>
            ) : (
              <span className="size-11 shrink-0" />
            )}
            <p className="min-w-0 flex-1 truncate text-center text-[13px] text-white/80" aria-live="polite" aria-atomic="true">
              {pic?.alt}
              <span className="sr-only">{place && place.of > 1 ? `, ${place.at} of ${place.of}` : ""}</span>
            </p>
            {place && place.of > 1 ? (
              <button type="button" onClick={() => go(place.next)} aria-disabled={place.next === null} aria-label="Next picture" className={navButton}>
                <ChevronRight className="size-5" />
              </button>
            ) : (
              <span className="size-11 shrink-0" />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
