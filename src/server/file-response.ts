import "server-only";
import { pipeline, type Readable } from "node:stream";
import { absolutePath, storedOnDisk, storedStat, streamStored, withLocalFile } from "./file-store";
import { cachedPatches, patchStream, rememberedPatches, type Patch } from "./media-clean";
import { contentTypeFor } from "./storage";

/** The policy every stored SVG is served with, whoever asks (an <img> of an SVG never runs scripts anyway). */
export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/**
 * A stored file as an HTTP response, with byte ranges (video seeking), a UTF-8 charset for text,
 * `nosniff`, a sandbox CSP (and a script-free one for SVG). `relPath` is under the files folder; traversal is
 * refused. Used by /api/files (signed in) and the share routes (/s/<token>/f/…). `clean` serves the
 * file without the generation data embedded in it (src/server/media-clean.ts): same size and byte
 * ranges, metadata blanked as it streams; a file whose metadata can't be read isn't served.
 *
 * The file is read through the storage layer (file-store.ts), so the answer is the same wherever it is kept. `patches`:
 * a clean file's patches worked out already (storedFileResponse does, for a file that isn't on this disk).
 */
export function fileResponse(request: Request, relPath: string, opts: { cache?: string; headers?: Record<string, string>; clean?: boolean; patches?: Patch[] | null } = {}): Response {
  let abs: string;
  try {
    abs = absolutePath(relPath);
  } catch {
    return new Response("Bad path", { status: 400 });
  }
  const stat = storedStat(relPath);
  if (!stat) return new Response("Not found", { status: 404, headers: opts.headers });
  const size = stat.size;
  const type = contentTypeFor(abs);
  const here = opts.clean && opts.patches === undefined ? storedOnDisk(relPath) : null;
  const patches = !opts.clean ? [] : opts.patches !== undefined ? opts.patches : here ? cachedPatches(here, stat, type) : null;
  if (!patches) return new Response("Not found", { status: 404, headers: opts.headers });
  const read = (range?: { start: number; end: number }): Readable => {
    const stream = streamStored(relPath, range);
    if (!patches.length) return stream;
    const patched = patchStream(patches, range?.start ?? 0);
    pipeline(stream, patched, () => {}); // a read error ends the response (pipeline destroys both)
    return patched;
  };
  // Opened when the body is first read: a body never read (Next answers HEAD with GET and drops the body) holds no
  // file open, and a file deleted in between (its run deleted) fails the read. A stream opened at once has no error
  // listener until it is read, so that ENOENT was an uncaught exception.
  const body = (range?: { start: number; end: number }): ReadableStream<Uint8Array> => {
    let chunks: AsyncIterator<Uint8Array> | undefined;
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          chunks ??= read(range)[Symbol.asyncIterator]();
          const { value, done } = await chunks.next();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        async cancel() {
          await chunks?.return?.();
        },
      },
      { highWaterMark: 0 },
    );
  };
  const headers: Record<string, string> = {
    // Transcripts, subtitles and scripts are UTF-8 text.
    "Content-Type": /^text\/|^application\/(json|x-subrip)$/.test(type) ? `${type}; charset=utf-8` : type,
    "Accept-Ranges": "bytes",
    "Cache-Control": opts.cache ?? "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    // Opened on its own, a stored file runs no script as this site (one could drive a ComfyUI that lets the site in).
    "Content-Security-Policy": "sandbox",
    ...opts.headers,
  };
  // An SVG opened on its own: its own styles and embedded (data:) pictures draw, nothing else loads or runs.
  if (type === "image/svg+xml") Object.assign(headers, { "Content-Security-Policy": SVG_CSP, "X-Content-Type-Options": "nosniff" });
  const download = new URL(request.url).searchParams.get("download");
  if (download) headers["Content-Disposition"] = `attachment; filename="${download.replace(/[^\w.-]/g, "_")}"`;
  const range = request.headers.get("range");
  const m = range && /bytes=(\d*)-(\d*)/.exec(range);
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new Response(body({ start, end }), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(body(), {
    headers: { ...headers, "Content-Length": String(size) },
  });
}

/**
 * fileResponse for a file in any place: what the routes answer with. A clean file that isn't on this disk has its
 * patches worked out from a short-lived copy the first time (remembered by its path, size and time), then streams
 * from where it is kept like any other.
 */
export async function storedFileResponse(request: Request, relPath: string, opts: { cache?: string; headers?: Record<string, string>; clean?: boolean } = {}): Promise<Response> {
  if (!opts.clean) return fileResponse(request, relPath, opts);
  let stat: ReturnType<typeof storedStat>;
  try {
    stat = storedStat(relPath);
    if (!stat || storedOnDisk(relPath)) return fileResponse(request, relPath, opts);
  } catch {
    return fileResponse(request, relPath, opts);
  }
  const type = contentTypeFor(relPath);
  const name = `stored:${relPath}`;
  let patches = rememberedPatches(name, stat);
  if (patches === undefined) {
    // Worked out once per file version: requests that arrive meanwhile wait for the same copy.
    const key = `${name}:${stat.size}:${stat.mtimeMs}`;
    let job = working.get(key);
    if (!job) {
      const version = stat;
      job = withLocalFile(relPath, (file) => cachedPatches(file, version, type, name)).finally(() => working.delete(key));
      working.set(key, job);
    }
    try {
      patches = await job;
    } catch (e) {
      // Gone meanwhile: not found, as on the disk. Anything else is the storage's trouble, not a missing file.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Response("Not found", { status: 404, headers: opts.headers });
      return new Response("This file can't be read just now. Try again in a moment.", { status: 503, headers: { ...opts.headers, "Retry-After": "5", "Cache-Control": "no-store" } });
    }
  }
  return fileResponse(request, relPath, { ...opts, patches });
}

/** Clean files whose patches are being worked out now, by file version. */
const working = new Map<string, Promise<Patch[] | null>>();
