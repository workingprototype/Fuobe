import "server-only";
import fs from "node:fs";
import { imageSize } from "@/lib/image-size";
import { probeMediaRangesSync, type MediaInfo } from "@/lib/media-probe";
import { otherHeaderInfo } from "./media-facts";

/**
 * What the checks of a run read from a stored file's header: its first bytes (its kind), a picture's size, and what a
 * clip's or a sound's header says (length, size, tracks). Worked out once as a file goes to S3-compatible storage,
 * while its bytes are still on this disk, and kept with the list of stored objects, so a check never waits for the
 * storage to answer them.
 */
export interface StoredFacts {
  /** The first bytes (at most FIRST_BYTES), base64. */
  first: string;
  /** A picture's size, read from its first PICTURE_BYTES as localHead gives them; null when they don't say. */
  picture: { width: number; height: number } | null;
  /** What storedMedia says of it. */
  media: MediaInfo | null;
  /** What storedMedia says of it with allContainers (a WebM, Matroska or AVI header too). */
  mediaAll: MediaInfo | null;
}

export const FIRST_BYTES = 64;
/** As much of a file's start as is read for a picture's size (storage.ts localHead). */
export const PICTURE_BYTES = 512 * 1024;
/** As much of a file's start as is read for its header, and the largest MP4 index (moov) read (storage.ts storedMedia). */
export const MEDIA_HEAD_BYTES = 1024 * 1024;
export const MEDIA_MOOV_BYTES = 64 * 1024 * 1024;

/** Bytes [start, end) of a file, read without holding up the server. */
export type ReadAsync = (start: number, end: number) => Promise<Buffer>;

/**
 * A file's facts from reads of its parts: the header reader asks for a few ranges, each from what the one before said,
 * so it is run on what is here so far, and the first range it lacks is fetched, until it lacks none.
 */
export async function factsFrom(read: ReadAsync, size: number, first?: Buffer): Promise<StoredFacts> {
  const have: { start: number; data: Buffer }[] = [{ start: 0, data: first ?? (await read(0, Math.min(size, MEDIA_HEAD_BYTES))) }];
  for (let round = 0; ; round++) {
    let lacks: { start: number; end: number } | null = null;
    const at = (start: number, end: number): Buffer => {
      end = Math.min(end, size);
      if (end <= start) return Buffer.alloc(0);
      const hit = have.find((h) => h.start <= start && end <= h.start + h.data.length);
      if (hit) return hit.data.subarray(start - hit.start, end - hit.start);
      lacks ??= { start, end };
      throw new Error("not read yet");
    };
    const media = probeMediaRangesSync(at, size, { headBytes: MEDIA_HEAD_BYTES, maxMoov: MEDIA_MOOV_BYTES });
    const next = lacks as { start: number; end: number } | null;
    if (next && round < 12) {
      have.push({ start: next.start, data: await read(next.start, Math.min(size, Math.max(next.end, next.start + 64 * 1024))) });
      continue;
    }
    const head = have[0].data;
    let mediaAll = media;
    if (!media) {
      try {
        mediaAll = otherHeaderInfo(head.subarray(0, Math.min(size, MEDIA_HEAD_BYTES)));
      } catch {
        mediaAll = null;
      }
    }
    return {
      first: head.subarray(0, FIRST_BYTES).toString("base64"),
      picture: imageSize(head.subarray(0, Math.min(size, PICTURE_BYTES))),
      media: next ? null : media,
      mediaAll: next ? null : mediaAll,
    };
  }
}

/** A file of this disk's facts, read without holding up the server; null when it can't be read. */
export async function factsOfFile(file: string, size: number, first?: Buffer): Promise<StoredFacts | null> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, "r");
    const h = fh;
    return await factsFrom(
      async (start, end) => {
        const buf = Buffer.alloc(Math.max(0, end - start));
        const { bytesRead } = await h.read(buf, 0, buf.length, start);
        return buf.subarray(0, bytesRead);
      },
      size,
      first && first.length >= Math.min(size, MEDIA_HEAD_BYTES) ? first.subarray(0, MEDIA_HEAD_BYTES) : undefined,
    );
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** Facts as they are kept in the database (JSON); null for none or ones that can't be read. */
export function parseFacts(text: string | null | undefined): StoredFacts | null {
  if (!text) return null;
  try {
    const f = JSON.parse(text) as StoredFacts;
    return typeof f?.first === "string" ? f : null;
  } catch {
    return null;
  }
}
