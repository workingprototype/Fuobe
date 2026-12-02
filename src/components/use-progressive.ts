"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { pageAfter, progressiveStart, restoredProgressive, syncProgressive, type ProgressiveState } from "@/lib/progressive";

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input, select, textarea';

/**
 * Render a long list a page at a time: `first` items up front (and in the server HTML), `page` more
 * whenever the sentinel element nears the viewport or is clicked. Starts over when `resetKey` changes
 * (a new search or filter).
 *
 * `moreFrom(event, list)` is the click handler for a "Show more" button: pressed from the keyboard,
 * it also moves focus to the first new item in `list` (the button itself may be gone afterwards).
 *
 * `memory` (a sessionStorage key): the count is kept when the list goes away (a card opened) and comes back for the same
 * filter, so Back returns to the same spot.
 */
export function useProgressive<T extends HTMLElement = HTMLButtonElement>(total: number, resetKey: string, first = 30, page = 40, memory?: string) {
  const [state, setState] = useState<ProgressiveState>(() => progressiveStart(resetKey, first));
  const synced = syncProgressive(state, resetKey, first);
  if (synced !== state) setState(synced);
  const shown = synced.shown;
  // Restored once, before paint, when the filter (read from the address after mount) is the one the count was kept for.
  // Kept only once settled, so a remount in development doesn't overwrite it with the first page.
  const restoring = useRef(!!memory);
  const scrollBack = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!memory || !restoring.current) return;
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(memory);
    } catch {}
    const back = restoredProgressive(raw, resetKey, first);
    if (!back) return;
    restoring.current = false;
    scrollBack.current = back.y ?? null;
    setState({ key: back.key, shown: back.shown });
  }, [memory, resetKey, first]);
  // With the kept cards in place, the page goes back to where it was scrolled.
  useLayoutEffect(() => {
    const y = scrollBack.current;
    if (y === null) return;
    scrollBack.current = null;
    window.scrollTo({ top: y, behavior: "instant" });
  }, [shown]);
  const latest = useRef(synced);
  useEffect(() => {
    latest.current = synced;
  });
  useEffect(() => {
    if (!memory) return;
    const settle = setTimeout(() => (restoring.current = false), 0);
    // Where the page was when a card was pressed: by unmount the next page may have scrolled to the top already, so a
    // scroll counts only once it rests.
    let y = window.scrollY;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const now = () => (y = window.scrollY);
    const onScroll = () => {
      clearTimeout(rest);
      rest = setTimeout(now, 150);
    };
    const keep = () => {
      if (restoring.current) return;
      try {
        sessionStorage.setItem(memory, JSON.stringify({ ...latest.current, y: Math.round(y) }));
      } catch {}
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointerdown", now, true);
    window.addEventListener("keydown", now, true);
    window.addEventListener("pagehide", keep);
    return () => {
      clearTimeout(settle);
      clearTimeout(rest);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerdown", now, true);
      window.removeEventListener("keydown", now, true);
      window.removeEventListener("pagehide", keep);
      keep();
    };
  }, [memory]);
  const more = useCallback(() => {
    restoring.current = false;
    setState((s) => ({ ...s, shown: pageAfter(s.shown, page) }));
  }, [page]);
  const moreFrom = useCallback(
    (e: React.MouseEvent, list: HTMLElement | null) => {
      const from = shown;
      more();
      // A click from Enter/Space has no pointer position (detail 0).
      if (e.detail !== 0 || !list) return;
      requestAnimationFrame(() => {
        const item = list.children[from] as HTMLElement | undefined;
        (item?.matches(FOCUSABLE) ? item : item?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
      });
    },
    [more, shown],
  );
  const sentinel = useRef<T>(null);
  const hasMore = shown < total;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && more(), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, more, shown]);
  return { shown, hasMore, more, moreFrom, sentinel, left: Math.max(0, total - shown) };
}
