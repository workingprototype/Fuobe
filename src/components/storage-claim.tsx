"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useViewer } from "@/lib/api";
import { claimForPage, storageClaimed, subscribeClaim, viewerStamp } from "@/lib/viewer-storage";

/** Once the viewer is known, what this browser kept for someone else is forgotten, before any draft comes back. */
export function StorageClaim() {
  const person = useViewer().data;
  const stamp = person ? viewerStamp(person) : null;
  useEffect(() => {
    if (stamp) claimForPage(stamp);
  }, [stamp]);
  return null;
}

/** True once kept drafts may be read: they belong to the person using the page. */
export function useStorageClaimed(): boolean {
  return useSyncExternalStore(subscribeClaim, storageClaimed, () => false);
}
