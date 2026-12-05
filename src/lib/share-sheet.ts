import { useSyncExternalStore } from "react";
import { copyWithToast } from "@/lib/clipboard";

/** The share sheet's part of `navigator` (a stand-in in tests). */
type Sheet = { share?: (data: ShareData) => Promise<void> } | undefined;

const here = (): Sheet => (typeof navigator === "undefined" ? undefined : navigator);

/** Whether this browser can hand a link to another app (a phone's share sheet). */
export function canShareSheet(nav: Sheet = here()): boolean {
  return typeof nav?.share === "function";
}

const noop = () => () => {};

/** canShareSheet after hydration (false on the server and the first client render). */
export function useCanShareSheet(): boolean {
  return useSyncExternalStore(noop, canShareSheet, () => false);
}

/** How the share sheet went: sent, closed by the person, or refused (or missing). */
export type ShareSheetResult = "shared" | "closed" | "refused";

/** Opens the share sheet with { title, url }. */
export async function openShareSheet(data: { title?: string; url: string }, nav: Sheet = here()): Promise<ShareSheetResult> {
  if (!nav?.share) return "refused";
  try {
    await nav.share(data);
    return "shared";
  } catch (e) {
    return (e as { name?: unknown } | null)?.name === "AbortError" ? "closed" : "refused";
  }
}

/** The share sheet with the link. A sheet the person closes says nothing; where it is refused, the link is copied instead. */
export async function shareLink(data: { title?: string; url: string }): Promise<void> {
  if ((await openShareSheet(data)) === "refused") await copyWithToast(data.url, "Link copied");
}
