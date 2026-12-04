"use client";

import { useEffect } from "react";
import { usePreviewPlayback } from "@/components/preset-preview";

/**
 * A looping cover or result clip that plays through the shared preview store (preset-preview.tsx): by itself while it is
 * on screen, never with Pause previews, reduced motion or Save-Data, and on a hover or keyboard focus when asked
 * (`handlers`, for a clip without its own controls). A press on its own controls is left as it is.
 */
export function usePreviewVideo(id: string, src: string | undefined) {
  const { ref, playing, handlers } = usePreviewPlayback<HTMLVideoElement>(id, { video: src });
  useEffect(() => {
    const v = ref.current;
    if (!v || !src) return;
    if (playing) {
      if (v.preload !== "auto") v.preload = "auto";
      void v.play().catch(() => {});
    } else if (!v.paused) v.pause();
  }, [playing, src, ref]);
  return { ref, handlers };
}
