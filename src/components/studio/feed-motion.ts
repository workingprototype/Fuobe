"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "@/lib/ui-motion";

/**
 * The feed's motion (motion.css: [data-enter], [data-arrive], [data-follow]). Only what happens while the studio is
 * open moves: a request just sent, and a result that finishes then. A feed that loads, a page that opens and a scroll
 * back show everything as it is, still.
 */

/** Runs this tab has seen in progress: when one of them finishes, its result arrives with motion. */
const live = new Set<string>();
/** The last "Keep going with this picture" row's height: a run on its way keeps that much room under it, so its row lands without pushing the feed. */
let rowHeight = 0;
/** The same for the Grid and the List, whose row (one, above the results) is shorter. */
let compactRowHeight = 0;

/** Large's row under its newest result, or the Grid's and List's row above the results. */
export type FollowRow = "large" | "compact";

/** The most a mark stays: an element that never animates (off screen, skipped) doesn't keep it to animate later. */
const MARK_MAX = 1500;

function mark(el: HTMLElement | null, attr: "data-enter" | "data-arrive" | "data-follow", i = 0) {
  if (!el || reducedMotion()) return;
  el.style.setProperty("--i", String(i));
  el.setAttribute(attr, "");
  let timer = 0;
  const clear = () => {
    window.clearTimeout(timer);
    el.removeEventListener("animationend", done);
    el.removeAttribute(attr);
  };
  // A result's light sweep (its ::after) is the last of its motion.
  const done = (e: AnimationEvent) => {
    if (e.target === el && (attr !== "data-arrive" || e.pseudoElement === "::after")) clear();
  };
  el.addEventListener("animationend", done);
  timer = window.setTimeout(clear, MARK_MAX);
}

/** A pending tile: its run is in progress in this tab. */
export function useLiveRun(id: string) {
  useEffect(() => {
    live.add(id);
  }, [id]);
}

/** A result tile: it settles in, with one light passing over it, when its run finished while the studio was open. */
export function useArrival<T extends HTMLElement>(id: string, index: number) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!live.has(id)) return;
    mark(ref.current, "data-arrive", index);
    // Every tile and the row of the same run mount in this commit: they all see it first.
    queueMicrotask(() => live.delete(id));
  }, [id, index]);
  return ref;
}

/**
 * Presses of Run whose card already rose in (useMakingCard), by when they were pressed: their run's own card takes its
 * place still. One entry per press, however often its card is drawn again (another results view shows it anew).
 */
const handed = new Set<number>();

/** The card a press of Run shows at once: it rises in itself, so the run's own card that takes its place doesn't again. */
export function useMakingCard(at: number) {
  useLayoutEffect(() => {
    handed.add(at);
  }, [at]);
}

/** Runs whose card was already drawn in this tab: drawn again (another results view), it shows as it is, still. */
const drawn = new Set<string>();

/** Whether a request rises in now: it was just sent (in progress, made in the last moments), never on a load. */
function enters(id: string, active: boolean, createdAt: number): boolean {
  if (drawn.has(id)) return false;
  drawn.add(id);
  if (!active || Date.now() - createdAt >= 15_000) return false;
  // The card of its press was on screen: the run takes its place without moving.
  const now = Date.now();
  const presses = [...handed].sort((x, y) => x - y);
  for (const at of presses) if (now - at > 2 * 60_000) handed.delete(at);
  const first = presses.find((at) => handed.has(at));
  if (first !== undefined) {
    handed.delete(first);
    return false;
  }
  return true;
}

/** A request's section: it rises in when it was just sent (in progress, made in the last moments), never on a load. */
export function useEnter<T extends HTMLElement>(id: string, active: boolean, createdAt: number) {
  const ref = useRef<T>(null);
  const seen = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (seen.current === id) return;
    seen.current = id;
    if (enters(id, active, createdAt)) mark(ref.current, "data-enter");
  }, [id, active, createdAt]);
  return ref;
}

/**
 * A request's tiles in a grid, which has no box around one request: they rise in together, one after another, when it
 * was just sent (as useEnter). Give each tile `ref={tile(i)}`.
 */
export function useEnterTiles(id: string, active: boolean, createdAt: number) {
  const tiles = useRef(new Map<number, HTMLElement>());
  const seen = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (seen.current === id) return;
    seen.current = id;
    if (!enters(id, active, createdAt)) return;
    for (const [i, el] of [...tiles.current].sort(([a], [b]) => a - b)) mark(el, "data-enter", i);
  }, [id, active, createdAt]);
  return useCallback(
    (i: number) => (el: HTMLElement | null) => {
      if (el) tiles.current.set(i, el);
      else tiles.current.delete(i);
    },
    [],
  );
}

/** The next-steps row under the newest result: remembers its height, and follows its result in when that just arrived. */
export function useFollowRow<T extends HTMLElement>(id: string, kind: FollowRow = "large") {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.offsetHeight > 0) {
      if (kind === "compact") compactRowHeight = el.offsetHeight;
      else rowHeight = el.offsetHeight;
    }
    if (live.has(id)) mark(el, "data-follow");
  }, [id, kind]);
  return ref;
}

/** The room a run on its way keeps for its row (0 until a row has been seen on this page). */
export function reservedRowHeight(kind: FollowRow = "large"): number {
  return kind === "compact" ? compactRowHeight : rowHeight;
}
