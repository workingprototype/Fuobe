"use client";

import { useEffect, useRef } from "react";
import { useIsGuest } from "@/lib/api";
import type { MediaKind } from "@/lib/catalog/types";
import { rememberedParams, storedInput, withParams, type InputParams } from "@/lib/input-address";

/** Sets or takes out params of the page's address in place, without a navigation (the router's search params follow). */
export function setAddressParams(set: Record<string, string | null>): void {
  const next = withParams(window.location.href, set);
  if (next) window.history.replaceState(null, "", next);
}

/**
 * Keeps a tool's input in its address, in the param the tool reads on arrival (`params`, by kind): a stored file (a
 * library pick, an upload once it is in, a dropped result) is written, so a reload opens on it again; a file still in
 * this browser is not, and a removed input is taken out. Nothing is taken out before the tool has had an input, so the
 * address it opened with is read first, and an input taken from the address as it was stays there. A guest's address
 * is left as it is.
 */
export function useRememberInput(value: { ref?: string; kind: MediaKind; uploading?: boolean } | null | undefined, params: InputParams): void {
  const url = storedInput(value);
  const ref = value?.ref;
  const kind = value?.kind;
  const present = !!value;
  const guest = useIsGuest();
  const had = useRef(false);
  const key = JSON.stringify(params);
  useEffect(() => {
    if (guest) return;
    if (!present && !had.current) return;
    had.current = true;
    const set = rememberedParams(JSON.parse(key) as InputParams, present ? { url, ref, kind } : null, new URLSearchParams(window.location.search));
    if (set) setAddressParams(set);
  }, [url, ref, kind, present, key, guest]);
}
