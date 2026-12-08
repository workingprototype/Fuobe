"use client";

import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BentoRelease, ReleaseTitle, usePlay } from "@/components/home/bento-islands";
import { IntentLink } from "@/components/intent-link";
import type { BentoSlide } from "@/lib/home-bento";
import { LEAD, LEAD_SEEN_KEY, leadOrder, nextIn, noteSeen, readSeen, type LeadCover, type LeadSeen, type LeadSlide } from "@/lib/home-lead";
import { releaseVideo } from "@/lib/media-release";
import { cn } from "@/lib/utils";
import { s } from "./home-bento-classes";

/** The release's pictures and their timing, as the first screen has them (home-bento.ts). */
export interface LeadReleasePictures {
  slides: BentoSlide[];
  every: number;
  fade: number;
  released: string;
}

/** The record of what this visitor has seen, or nothing on record where the browser keeps none. */
function loadSeen(): LeadSeen {
  try {
    return readSeen(window.localStorage.getItem(LEAD_SEEN_KEY));
  } catch {
    return {};
  }
}

/** Notes `key` as seen now (read again first: another tab may have written since). */
function storeSeen(key: string) {
  try {
    window.localStorage.setItem(LEAD_SEEN_KEY, JSON.stringify(noteSeen(loadSeen(), key, Date.now())));
  } catch {
    // A browser that keeps nothing: every visit is a first one.
  }
}

/** Whether `el` is at least half on screen in a visible tab. */
function useOnScreen(el: React.RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let seen = false;
    const update = () => setOn(seen && !document.hidden);
    const io = new IntersectionObserver(
      ([e]) => {
        seen = e.isIntersecting && e.intersectionRatio >= 0.5;
        update();
      },
      { threshold: [0, 0.5, 1] },
    );
    io.observe(node);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [el]);
  return on;
}

/**
 * A new cover in the lead tile: its still, and over it its clip once the tile has played (`load`), shown from the
 * moment it stands on its first frame (`start`). It plays while `run`, once, and tells the tile when it is through
 * (`onDone`): at its end, LEAD.clipMs in at most, or, when the clip can't play, after LEAD.stillMs on its still. A
 * clip that comes round again starts over. Decorative: the tile's link names it.
 */
function CoverMedia({ slide, sizes, lcp, load, run, onDone }: { slide: LeadCover; sizes: string; lcp: boolean; load: boolean; run: boolean; onDone: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  // Whether it has played through this time round: the next time it is on screen, it starts over.
  const through = useRef(false);
  const onDoneNow = useRef(onDone);
  useEffect(() => {
    onDoneNow.current = onDone;
  });
  const done = useRef(() => {
    through.current = true;
    onDoneNow.current();
  });
  const clip = load ? slide.clip : undefined;

  useEffect(() => {
    const v = video.current;
    return () => releaseVideo(v);
  }, [clip]);

  // Played while it is the slide on screen and the first screen moves; back to its first frame when it comes round again.
  useEffect(() => {
    const v = video.current;
    if (!v || !clip) return;
    if (!run) return void v.pause();
    if (through.current || v.ended) v.currentTime = slide.start;
    through.current = false;
    void v.play().catch(() => {});
  }, [run, clip, slide.start]);

  // Its time on screen while it plays, a quarter of a second at a time: through once its clip has played LEAD.clipMs
  // or ended, or after LEAD.stillMs with no clip playing (none, or one that can't be had).
  useEffect(() => {
    if (!run) return;
    let still = 0;
    const t = window.setInterval(() => {
      const v = video.current;
      const playing = !!v && ready && v.currentTime > slide.start;
      if (!playing) still += 250;
      if ((v && ready && (v.ended || (v.currentTime - slide.start) * 1000 >= LEAD.clipMs)) || still >= LEAD.stillMs) done.current();
    }, 250);
    return () => clearInterval(t);
  }, [run, ready, slide.start]);

  return (
    <>
      <picture className={s.pic}>
        {slide.still.avif.length > 0 && <source type="image/avif" srcSet={slide.still.avif.map((a) => `${a.src} ${a.w}w`).join(", ")} sizes={sizes} />}
        <img
          src={slide.still.fallback}
          srcSet={slide.still.jpeg.map((a) => `${a.src} ${a.w}w`).join(", ")}
          sizes={sizes}
          alt=""
          width={1024}
          height={768}
          loading={lcp ? "eager" : "lazy"}
          fetchPriority={lcp ? "high" : "low"}
          decoding={lcp ? "sync" : "async"}
          draggable={false}
          className={s.fill}
        />
      </picture>
      {clip && (
        <video
          ref={video}
          src={clip}
          muted
          playsInline
          preload="auto"
          className={cn(s.fill, s.leadClip)}
          data-ready={ready || undefined}
          onLoadedMetadata={(e) => {
            if (slide.start > 0) e.currentTarget.currentTime = slide.start;
          }}
          onLoadedData={slide.start > 0 ? undefined : () => setReady(true)}
          onSeeked={slide.start > 0 ? () => setReady(true) : undefined}
          onEnded={() => done.current()}
          onError={() => setReady(false)}
        />
      )}
    </>
  );
}

/**
 * Home's lead tile: what is new on Fuobe (src/lib/home-lead.ts). One link whose place, name and words follow the slide on
 * screen: the newest covers, each playing its clip once over its still, and the latest release, LEAD.releasePictures of
 * its pictures fading one into the next (the ones after them the next time it comes round); each fades in over the one
 * before (the release's fade). The server's order (the newest cover, the release, the other covers) is in the HTML,
 * its first still the first screen's biggest picture; once in the browser it orders them for this visitor (leadOrder: what they haven't seen first) and, where that starts elsewhere, fades to
 * that slide as soon as its still is in. A slide on screen for LEAD.seenMs counts as seen (LEAD_SEEN_KEY). It moves only
 * while the first screen does (usePlay: on screen, the tab visible, previews not paused, no reduced motion or
 * Save-Data), and stays on its slide where it stopped. Only the slide on screen and the next have media; the next one's
 * once the tile has first played.
 */
export function BentoLead({ slides, release, sizes, className }: { slides: LeadSlide[]; release: LeadReleasePictures; sizes: string; className?: string }) {
  const play = usePlay();
  const tile = useRef<HTMLAnchorElement>(null);
  const onScreen = useOnScreen(tile);
  const byKey = new Map(slides.map((x) => [x.key, x]));
  const [order, setOrder] = useState(() => slides.map((x) => x.key));
  const [cur, setCur] = useState(order[0]);
  const [prev, setPrev] = useState<string | null>(null);
  // The slide to go to once its still is in, and whether the slides have turned yet (the words fade in from then on).
  const [want, setWant] = useState<string | null>(null);
  const [turned, setTurned] = useState(false);
  // The next slide's media are asked for once the tile has played.
  const [armed, setArmed] = useState(false);
  if (play && !armed) setArmed(true);
  // The release's picture to start on, and the one to start on the next time it comes round (set once it is out of sight).
  const relKey = slides.find((x) => x.kind === "release")?.key;
  const [relFrom, setRelFrom] = useState(0);
  const relNext = useRef(0);

  const curNow = useRef(cur);
  const wantNow = useRef<string | null>(null);
  const loaded = useRef(new Set<string>());
  const show = useCallback((k: string) => {
    wantNow.current = null;
    setWant(null);
    if (k === curNow.current) return;
    setPrev(curNow.current);
    curNow.current = k;
    setCur(k);
    setTurned(true);
  }, []);
  // To slide `k`: at once when its still is in, else once it is.
  const go = useCallback(
    (k: string) => {
      if (loaded.current.has(k)) return show(k);
      wantNow.current = k;
      setWant(k);
    },
    [show],
  );
  const orderNow = useRef(order);
  useEffect(() => {
    orderNow.current = order;
  });
  // A slide's still is in: shown if the tile is waiting for it. One that can't be had is passed over.
  const stillIn = useCallback(
    (k: string, ok: boolean) => {
      if (ok) loaded.current.add(k);
      if (wantNow.current !== k) return;
      if (ok) return show(k);
      wantNow.current = null;
      setWant(null);
      const after = nextIn(orderNow.current, k);
      if (after !== curNow.current) go(after);
    },
    [show, go],
  );
  // A slide through: the next one, once (a late call from a slide no longer on screen changes nothing).
  const finish = useCallback(
    (k: string) => {
      if (k !== curNow.current || orderNow.current.length < 2 || wantNow.current) return;
      go(nextIn(orderNow.current, k));
    },
    [go],
  );

  // This visitor's order, from what this browser has seen, once the page is in the browser.
  useEffect(() => {
    const covers = slides.filter((x) => x.kind === "cover").map((x) => x.key);
    const rel = slides.find((x) => x.kind === "release")?.key;
    if (!rel) return;
    const mine = leadOrder(covers, rel, loadSeen(), Date.now());
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after hydration, so the HTML stays everyone's
    setOrder(mine);
    orderNow.current = mine;
    if (mine[0] !== curNow.current) go(mine[0]);
    // The slides are the page's; read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The slide fading out drops away once the one over it is in, so it can fade in again later; the release, out of
  // sight, is set to start on its next pictures (its still is in once that picture is).
  useEffect(() => {
    if (!prev) return;
    const t = window.setTimeout(() => {
      setPrev(null);
      if (prev === relKey && relNext.current !== relFrom) {
        loaded.current.delete(prev);
        setRelFrom(relNext.current);
      }
    }, release.fade + 150);
    return () => clearTimeout(t);
  }, [prev, cur, release.fade, relKey, relFrom]);

  // On screen for LEAD.seenMs: seen.
  useEffect(() => {
    if (!onScreen) return;
    const t = window.setTimeout(() => storeSeen(cur), LEAD.seenMs);
    return () => clearTimeout(t);
  }, [onScreen, cur]);

  const next = nextIn(order, cur);
  const words = byKey.get(cur)!;
  const first = slides[0].key;
  return (
    <IntentLink ref={tile} href={words.href} aria-label={words.label} data-tile="release" className={cn(s.tile, className)}>
      <span className={s.pic}>
        {order.map((k) => {
          const x = byKey.get(k)!;
          const media = k === cur || k === prev || k === want || (armed && k === next);
          return (
            <LeadLayer key={k} k={k} still={x.kind === "release" ? `${k}#${relFrom}` : k} on={k === cur} prev={k === prev} fade={release.fade} media={media} onStill={stillIn}>
              {media &&
                (x.kind === "cover" ? (
                  <CoverMedia slide={x} sizes={sizes} lcp={k === first} load={armed} run={play && k === cur} onDone={() => finish(k)} />
                ) : (
                  <BentoRelease
                    key={relFrom}
                    slides={release.slides}
                    sizes={sizes}
                    every={order.length > 1 ? LEAD.releaseEvery : release.every}
                    fade={release.fade}
                    lead={k === first}
                    active={k === cur}
                    from={relFrom}
                    turns={order.length > 1 ? LEAD.releasePictures : undefined}
                    onRound={
                      order.length > 1
                        ? (n) => {
                            relNext.current = n;
                            finish(k);
                          }
                        : undefined
                    }
                  />
                ))}
            </LeadLayer>
          );
        })}
      </span>
      <span aria-hidden key={`chip-${cur}`} className={s.newBadge} data-turned={turned || undefined}>
        <span className={s.newDot} />
        {words.chip}
      </span>
      <span aria-hidden className={s.shade} />
      <span aria-hidden key={`copy-${cur}`} className={s.copy} data-turned={turned || undefined}>
        <span className={cn(s.meta, s.big)}>{words.meta}</span>
        <span className={s.title}>{words.kind === "release" ? <ReleaseTitle released={release.released} /> : words.title}</span>
        {words.line && <span className={s.line}>{words.line}</span>}
        <span className={s.cta}>
          {words.cta} <ArrowRight className="size-3.5" />
        </span>
      </span>
      <span aria-hidden className={s.corner}>
        <ArrowUpRight className="size-3.5" />
      </span>
    </IntentLink>
  );
}

/**
 * One slide's layer: shown (`on`, fading in over the one before), under it while it fades (`prev`), or out of sight.
 * It tells the tile when its first picture (`still`: a name for it) is in (`onStill`: true) or can't be had (false), so
 * the tile never fades to a slide with nothing to show.
 */
function LeadLayer({
  k,
  still,
  on,
  prev,
  fade,
  media,
  onStill,
  children,
}: {
  k: string;
  still: string;
  on: boolean;
  prev: boolean;
  fade: number;
  media: boolean;
  onStill: (k: string, ok: boolean) => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const img = ref.current?.querySelector("img");
    if (!media || !img) return;
    const done = () => onStill(k, img.naturalWidth > 0);
    if (img.complete && img.currentSrc) return void done();
    img.addEventListener("load", done);
    img.addEventListener("error", done);
    return () => {
      img.removeEventListener("load", done);
      img.removeEventListener("error", done);
    };
  }, [media, k, still, onStill]);
  return (
    <span ref={ref} className={s.leadSlide} data-slide={k} data-on={on || undefined} data-prev={prev || undefined} style={{ "--fade": `${fade}ms` } as React.CSSProperties}>
      {children}
    </span>
  );
}
