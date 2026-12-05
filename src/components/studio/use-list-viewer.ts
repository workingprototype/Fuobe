"use client";

import { useCallback, useRef, useState } from "react";
import type { Generation } from "@/lib/catalog/types";

/** Where item `pos` sits in a list of `length`: its neighbours (null at either end) and its place counted from 1. */
export function listPlace(pos: number, length: number): { prev: number | null; next: number | null; at: number; of: number } | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= length) return null;
  return { prev: pos > 0 ? pos - 1 : null, next: pos < length - 1 ? pos + 1 : null, at: pos + 1, of: length };
}

/**
 * A list of tiles that open the result viewer: its arrows, keys and swipes browse the list, "3 / 12" says where you
 * are, and closing it puts the focus on the tile of the one you were on. Put `tile(id)` as the ref of each tile's
 * button, call `open(id)` from it, and render `<Viewer {...viewer} index={0} />` while `viewer` is set.
 */
export function useListViewer(items: readonly Generation[]) {
  const [openId, setOpenId] = useState<string | null>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const tile = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (!el) return;
      tiles.current.set(id, el);
      return () => {
        if (tiles.current.get(id) === el) tiles.current.delete(id);
      };
    },
    [],
  );
  const pos = openId === null ? -1 : items.findIndex((g) => g.id === openId);
  const place = listPlace(pos, items.length);
  const viewer = place
    ? {
        generation: items[pos],
        onPrev: place.prev === null ? undefined : () => setOpenId(items[place.prev!].id),
        onNext: place.next === null ? undefined : () => setOpenId(items[place.next!].id),
        position: { at: place.at, of: place.of },
        onClose: (how?: "leave" | "hidden") => {
          const id = items[pos].id;
          setOpenId(null);
          // The viewer gives the focus back to the tile that opened it; after browsing, the one you were on takes it.
          if (!how) requestAnimationFrame(() => tiles.current.get(id)?.focus());
        },
      }
    : null;
  return { open: setOpenId, tile, viewer };
}
