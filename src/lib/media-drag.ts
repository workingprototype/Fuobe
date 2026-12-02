/** A finished result dragged from the feed into a composer: attached by its address, never uploaded again. */
import type { MediaKind } from "@/lib/catalog/types";

export const MEDIA_MIME = "application/x-fuobe-media";

export interface DraggedMedia {
  url: string;
  kind: MediaKind;
}

const KINDS = new Set<MediaKind>(["image", "video", "audio"]);

/** One of this site's own files ("/api/files/…", or its full address on this origin), as its path. */
export function ownFile(url: string, origin: string): string | null {
  if (/^\/api\/files\//.test(url)) return url;
  try {
    const u = new URL(url);
    return u.origin === origin && u.pathname.startsWith("/api/files/") ? `${u.pathname}${u.search}` : null;
  } catch {
    return null;
  }
}

/** Whether a result can be dragged into a composer: a picture, a clip or a sound kept here. */
export const draggableMedia = (o: { url: string; kind: MediaKind }, origin: string): boolean => KINDS.has(o.kind) && !!ownFile(o.url, origin);

/** Puts a result on a drag: its address and kind for a composer, and a plain link for anything else. */
export function setMediaDrag(dt: Pick<DataTransfer, "setData"> & { effectAllowed: DataTransfer["effectAllowed"] }, o: { url: string; kind: MediaKind }, origin: string): void {
  const path = ownFile(o.url, origin);
  if (!path || !KINDS.has(o.kind)) return;
  dt.setData(MEDIA_MIME, JSON.stringify({ url: path, kind: o.kind } satisfies DraggedMedia));
  dt.setData("text/uri-list", new URL(path, origin).href);
  dt.effectAllowed = "copy";
}

/** A drag that carries a result (its data can only be read on drop; the type shows while it moves). */
export const carriesMedia = (types: readonly string[] | DOMStringList): boolean => [...(types as Iterable<string>)].includes(MEDIA_MIME);

/** The result a drop carries, or null (anything malformed, or a file that isn't this site's own). */
export function readMediaDrag(dt: Pick<DataTransfer, "getData">, origin: string): DraggedMedia | null {
  try {
    const v = JSON.parse(dt.getData(MEDIA_MIME) || "null") as Partial<DraggedMedia> | null;
    if (!v || typeof v.url !== "string" || !KINDS.has(v.kind as MediaKind)) return null;
    const url = ownFile(v.url, origin);
    return url ? { url, kind: v.kind as MediaKind } : null;
  } catch {
    return null;
  }
}
