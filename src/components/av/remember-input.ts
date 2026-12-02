"use client";

import { useEffect, useRef } from "react";
import type { MediaKind } from "@/lib/catalog/types";
import { inputParams, storedInput, withParams, type InputParams } from "@/lib/input-address";

/** Sets or takes out params of the page's address in place, without a navigation (the router's search params follow). */
export function setAddressParams(set: Record<string, string | null>): void {
  const next = withParams(window.location.href, set);
  if (next) window.history.replaceState(null, "", next);
}

/**
 * Keeps a tool's input in its address, in the param the tool reads on arrival (`params`, by kind): a stored file (a
 * library pick, an upload once it is in, a dropped result) is written, so a reload opens on it again; a file still in
 * this browser is not, and a removed input is taken out. Nothing is taken out before the tool has had an input, so the
 * address it opened with is read first.
 */
export function useRememberInput(value: { ref?: string; kind: MediaKind; uploading?: boolean } | null | undefined, params: InputParams): void {
  const url = storedInput(value);
  const kind = value?.kind;
  const present = !!value;
  const had = useRef(false);
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!present && !had.current) return;
    had.current = true;
    setAddressParams(inputParams(JSON.parse(key) as InputParams, url && kind ? { url, kind } : null));
  }, [url, kind, present, key]);
}
