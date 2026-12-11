import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { db } from "./db";
import { imageSize } from "@/lib/image-size";
import { FIRST_BYTES, PICTURE_BYTES } from "./stored-facts";
import { absolutePath, adoptStored, allOnDisk, FILES_DIR, knownFacts, openStored, putStored, readStored, readStoredRange, removeStored, replaceStored, scratchDir, storedKey, storedStat, warmStored } from "./file-store";
import type { MediaKind } from "@/lib/catalog/types";
import { probeMediaRangesSync, type MediaInfo } from "@/lib/media-probe";
import { fetchRemote } from "./remote-fetch";
import { tenant, tenantAccount } from "./tenant";
import { accountInputLimit } from "./account-files";
import { assetAccount, fileAccount, generationAccount } from "./account-library";
import { otherHeaderInfo } from "./media-facts";
import { exampleHead, exampleStat, isExampleRef, readExampleFile } from "./example-files";
import { contentTypeFor } from "./content-types";

// The files folder, a path inside it and the scratch folder: file-store.ts, which every read and write goes through.
export { absolutePath, FILES_DIR, scratchDir };
// A file's type from its name (content-types.ts, which the storage layer uses too).
export { contentTypeFor };

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/webm": "webm",
  // Text outputs (transcripts, translations, scripts) and 3D models.
  "text/plain": "txt",
  "application/x-subrip": "srt",
  "text/vtt": "vtt",
  "application/json": "json",
  "model/gltf-binary": "glb",
  "model/gltf+json": "gltf",
  // Gaussian splats (TripoSplat on fal writes .ply; the open TripoSplat graph writes .spz).
  "model/ply": "ply",
  "model/x-spz": "spz",
  "model/x-ksplat": "ksplat",
  // Pro exports: FFV1 in Matroska, EXR frames (ComfyUI's /view says image/aces) and their zip.
  "video/x-matroska": "mkv",
  // Character Swap Studio takes AVI clips (Akatz Labs' tool does).
  "video/x-msvideo": "avi",
  "image/x-exr": "exr",
  "image/aces": "exr",
  "application/zip": "zip",
};

export function kindFor(contentType: string): MediaKind {
  const type = contentType.split(";")[0].trim().toLowerCase();
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  // Transcripts, translations and scripts: plain text, subtitles or JSON cue lists.
  if (type.startsWith("text/") || type === "application/json" || type === "application/x-subrip") return "text";
  if (type.startsWith("model/")) return "model3d";
  return "image";
}

export interface Asset {
  id: string;
  kind: MediaKind;
  name: string | null;
  relPath: string;
  contentType: string;
  size: number;
  /** "derived": a picture a tool rendered for a model (a layer, a region, a mask), not listed with your uploads. */
  source: "upload" | "generation" | "derived";
  generationId: string | null;
  createdAt: number;
  url: string;
  /** Public sign-up: the account the file belongs to (its upload, or a file of its run); absent for the owner's. */
  accountId?: string;
}

interface AssetRow {
  id: string;
  kind: MediaKind;
  name: string | null;
  rel_path: string;
  content_type: string;
  size: number;
  source: Asset["source"];
  generation_id: string | null;
  created_at: number;
  account_id?: string | null;
}

export function fileUrl(relPath: string): string {
  return `/api/files/${relPath.split(path.sep).join("/")}`;
}

function toAsset(r: AssetRow): Asset {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    relPath: r.rel_path,
    contentType: r.content_type,
    size: r.size,
    source: r.source,
    generationId: r.generation_id,
    createdAt: r.created_at,
    url: fileUrl(r.rel_path),
    ...(r.account_id ? { accountId: r.account_id } : {}),
  };
}

/** `accountId`: the account a file is stored for (default: the tenant's, else the account whose run made it). */
type NewAsset = { contentType: string; name?: string; source: Asset["source"]; generationId?: string; accountId?: string };

/** The account a new file belongs to: given, the work's tenant, or the account whose run made it (null: the owner). */
function ownerOf(opts: NewAsset): string | null {
  return opts.accountId ?? tenantAccount() ?? (opts.generationId ? generationAccount(opts.generationId) : null) ?? null;
}

/**
 * Store a file under files/<outputs|uploads>/<day>/<id>.<ext>: `put` writes it there, then its row is added. The
 * extension comes from the type. A type Fuobe doesn't know keeps the plain extension of the owner's file name (a rig's
 * .fbx, an Assist source's .pdf or .md), never a page or script one (.html, .svg, .js), and an account's file name never
 * picks it: those are stored as .bin.
 */
function addAsset(opts: NewAsset, put: (relPath: string) => number): Asset {
  const id = nanoid(12);
  const account = ownerOf(opts);
  const named = opts.name?.includes(".") ? opts.name.split(".").pop()?.toLowerCase() : undefined;
  const fromName = !account && named && /^[a-z0-9]{1,8}$/.test(named) && !/^(html?|xht|xhtml|xml|svgz?|js|mjs)$/.test(named) ? named : undefined;
  const ext = EXT_BY_TYPE[opts.contentType.split(";")[0].trim()] ?? fromName ?? "bin";
  const day = new Date().toISOString().slice(0, 10);
  const relPath = path.join(/*turbopackIgnore: true*/ opts.source === "generation" ? "outputs" : "uploads", day, `${id}.${ext}`);
  const size = put(relPath);
  const row: AssetRow = {
    id,
    kind: kindFor(opts.contentType),
    name: opts.name ?? null,
    rel_path: relPath,
    content_type: opts.contentType,
    size,
    source: opts.source,
    generation_id: opts.generationId ?? null,
    created_at: Date.now(),
    account_id: account,
  };
  db()
    .prepare(
      `INSERT INTO assets (id, kind, name, rel_path, content_type, size, source, generation_id, created_at, account_id)
       VALUES (@id, @kind, @name, @rel_path, @content_type, @size, @source, @generation_id, @created_at, @account_id)`,
    )
    .run(row);
  return toAsset(row);
}

export function saveFile(opts: NewAsset & { data: Buffer }): Asset {
  return addAsset(opts, (rel) => {
    putStored(rel, opts.data);
    return opts.data.length;
  });
}

/**
 * A file that is already ready on disk (a zip a provider wrote while finishing a job) becomes an asset:
 * moved into the files folder, not copied. `from` must be on the same file system (scratchDir()).
 */
export function adoptFile(opts: NewAsset & { from: string }): Asset {
  return addAsset(opts, (rel) => {
    const size = fs.statSync(opts.from).size;
    adoptStored(rel, opts.from);
    return size;
  });
}

/**
 * A provider's result already written to the scratch folder (a song's stems, unpacked from their zip there): its run
 * keeps it as `scratch:<name>`, and saving the run moves the file in (adoptFile), counted against an account's room
 * like any other result. The name is random and long, so a provider's answer can't point at another run's file.
 */
const SCRATCH_OUTPUT = /^scratch:(out-[A-Za-z0-9_-]{21}\.[a-z0-9]{1,5})$/;

export function newScratchOutput(ext: string): { file: string; url: string } {
  const name = `out-${nanoid(21)}.${ext.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "bin"}`;
  return { file: path.join(scratchDir(), name), url: `scratch:${name}` };
}

/** The file a `scratch:` result names, when it is still there. */
export function scratchOutputFile(url: string): string | null {
  const m = SCRATCH_OUTPUT.exec(url);
  if (!m) return null;
  const file = path.join(scratchDir(), m[1]);
  return fs.existsSync(file) ? file : null;
}

export function getAsset(id: string): Asset | null {
  const row = db().prepare("SELECT * FROM assets WHERE id = ?").get(id) as AssetRow | undefined;
  return row ? toAsset(row) : null;
}

/** Newest first; page with `before` (+ `beforeId`): the last asset of the previous page. Derived renders only when asked for. */
export function listAssets(opts: { source?: Asset["source"]; kind?: MediaKind; limit?: number; before?: number; beforeId?: string; accountId?: string | null }): Asset[] {
  // The owner's files, or with `accountId` that account's own (public sign-up: its uploads and results are its own).
  const where: string[] = [opts.accountId ? "account_id = ?" : "account_id IS NULL"];
  const args: unknown[] = opts.accountId ? [opts.accountId] : [];
  if (opts.source) {
    where.push("source = ?");
    args.push(opts.source);
  } else where.push("source != 'derived'");
  if (opts.kind) {
    where.push("kind = ?");
    args.push(opts.kind);
  }
  if (opts.before) {
    where.push(opts.beforeId ? "(created_at < ? OR (created_at = ? AND id < ?))" : "created_at < ?");
    args.push(...(opts.beforeId ? [opts.before, opts.before, opts.beforeId] : [opts.before]));
  }
  const sql = `SELECT * FROM assets ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
  return (db().prepare(sql).all(...args, opts.limit ?? 100) as AssetRow[]).map(toAsset);
}

export function deleteAsset(id: string): void {
  const a = getAsset(id);
  if (!a) return;
  removeStored(a.relPath);
  db().prepare("DELETE FROM assets WHERE id = ?").run(id);
  // What was kept of its bytes for the linked apps' API (file-fingerprints.ts) goes with it.
  db().prepare("DELETE FROM file_fingerprints WHERE asset_id = ?").run(id);
}

/**
 * A stored file's bytes replaced in place (same id, path, address and type), its size recorded again: a run's result the
 * server finishes before the run is done (a crop to the aspect ratio asked). Written beside it first, then moved over it.
 */
export function rewriteAsset(id: string, data: Buffer): Asset | null {
  const a = getAsset(id);
  if (!a) return null;
  replaceStored(a.relPath, data);
  db().prepare("UPDATE assets SET size = ? WHERE id = ?").run(data.length, id);
  return { ...a, size: data.length };
}

/**
 * The first bytes of a file saved in Fuobe (an /api/files/ URL or an asset id), read at once: enough for a picture's
 * size (src/lib/image-size.ts). Null for a link elsewhere, a data URI or a file that's gone.
 */
export function localHead(ref: string, maxBytes = PICTURE_BYTES): Buffer | null {
  // One of Fuobe's published example inputs: the same for everyone (example-files.ts).
  if (isExampleRef(ref)) return exampleHead(ref, maxBytes);
  try {
    const rel = askedRel(ref);
    if (!rel) return null;
    // A file's kind by its first bytes: noted as it was stored in S3-compatible storage, so nothing waits for it.
    if (maxBytes <= FIRST_BYTES) {
      const st = storedStat(rel);
      const known = st ? knownFacts(rel, st) : null;
      if (st && known) return Buffer.from(known.first, "base64").subarray(0, Math.min(maxBytes, st.size));
    }
    const file = openStored(rel);
    if (!file) return null;
    try {
      return file.read(0, Math.min(maxBytes, file.size));
    } finally {
      file.close();
    }
  } catch {
    return null;
  }
}

/**
 * The stored file an /api/files/ URL or an asset id names, when the asker may read it; null otherwise. Inside a tenant (a
 * visitor's price check, an account's run): only its own files, and no word on whether another one exists.
 */
function askedRel(ref: string): string | null {
  const rel = ref.startsWith("/api/files/") ? filesRel(ref) : /^[\w-]{6,40}$/.test(ref) ? getAsset(ref)?.relPath : undefined;
  if (!rel) return null;
  return tenant() && !ownsRef(ref, rel) ? null : rel;
}

/**
 * A picture's size from its header (PNG, JPEG, WebP, GIF, SVG), for a check or a plan: as noted when the file was stored
 * in S3-compatible storage, so nothing waits for the storage; else read from its start (localHead). Undefined: no such
 * file for this asker; null: its header doesn't say.
 */
export function pictureSize(ref: string): { width: number; height: number } | null | undefined {
  if (!isExampleRef(ref)) {
    try {
      const rel = askedRel(ref);
      if (!rel) return undefined;
      const st = storedStat(rel);
      if (!st) return undefined;
      const known = knownFacts(rel, st);
      if (known) return known.picture;
    } catch {
      return undefined;
    }
  }
  const head = localHead(ref);
  return head ? imageSize(head) : undefined;
}

/**
 * Resolve an asset reference from the UI (asset id, /api/files/... URL, http(s) URL or data URI)
 * to bytes + content type.
 */
export async function readRef(ref: string): Promise<{ data: Buffer; contentType: string; name: string }> {
  // An account's run (or a visitor's price check): only its own files (guardRef), and none bigger than an upload may be.
  if (tenant()) guardRef(ref);
  const read = async (rel: string, contentType: string) => {
    if (tenant()) {
      const limit = accountInputLimit(contentType);
      const st = storedStat(rel);
      // A file that is gone fails the read below, as it always did.
      if (st && st.size > limit.bytes) throw new RefError(limit.message, 413);
    }
    // Read without holding up the server.
    return readStored(rel);
  };
  if (ref.startsWith("data:")) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(ref);
    if (!m) throw new Error("Malformed data URI");
    const contentType = m[1] ?? "application/octet-stream";
    const data = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]));
    return { data, contentType, name: `input.${EXT_BY_TYPE[contentType] ?? "bin"}` };
  }
  // One of Fuobe's published example inputs (a page's example, loaded into the composer): read from disk, never a link.
  if (isExampleRef(ref)) {
    const f = await readExampleFile(ref);
    if (tenant()) {
      const limit = accountInputLimit(f.contentType);
      if (f.data.length > limit.bytes) throw new RefError(limit.message, 413);
    }
    return f;
  }
  if (ref.startsWith("/api/files/")) {
    // The same path guardRef checked: the query left out, decoded once, never a step out of its folder.
    const rel = filesRel(ref);
    if (rel === null) throw new Error("Invalid path");
    const abs = absolutePath(rel);
    const contentType = contentTypeFor(abs);
    return { data: await read(rel, contentType), contentType, name: path.basename(abs) };
  }
  if (/^https?:\/\//.test(ref)) {
    // Public links only: never this machine or its private network (see remote-fetch.ts).
    const res = await fetchRemote(ref);
    const path0 = new URL(res.url).pathname;
    const header = res.contentType && res.contentType !== "application/octet-stream" ? res.contentType : null;
    return { data: res.data, contentType: header ?? contentTypeFor(path0), name: path0.split("/").pop() || "input" };
  }
  const asset = getAsset(ref);
  if (!asset) throw new Error(`Unknown asset ${ref}`);
  return {
    data: await read(asset.relPath, asset.contentType),
    contentType: asset.contentType,
    name: asset.name ?? path.basename(asset.relPath),
  };
}

// ---------------------------------------------------------------------------
// Public sign-up: an account's run reads only its own files

/** A file a run may not read: `status` is the HTTP answer a route gives (403 a link; 404 a file that isn't here for this tenant; 413 too big). */
export class RefError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 404 | 413,
  ) {
    super(message);
  }
}

export const LINK_INPUT_MESSAGE = "Upload the file to use it here.";
export const GONE_MESSAGE = "That file has expired. Upload it again.";

/**
 * A stored file's path under the files folder, from an /api/files/… reference: the query and fragment left out, then
 * decoded once. Null when it isn't one, doesn't decode, or a part of it is empty, "." or "..", or holds a backslash, a
 * colon or a NUL. Every check and every read goes by it, so the path a check looks up is always the path that is read.
 */
export function filesRel(ref: string): string | null {
  if (!ref.startsWith("/api/files/")) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(ref.slice("/api/files/".length).split(/[?#]/)[0]);
  } catch {
    return null;
  }
  return rel.split("/").every((p) => p && p !== "." && p !== ".." && !/[\\:\0]/.test(p)) ? rel : null;
}

/**
 * Whether the tenant owns this file (an account: its own; a guest: none). One lookup, the same for another's file, one
 * held for its check and one that isn't stored: each is false.
 */
function ownsRef(ref: string, rel?: string | null): boolean {
  const who = tenantAccount();
  if (!who) return false;
  if (ref.startsWith("/api/files/")) {
    const r = rel ?? filesRel(ref);
    return !!r && fileAccount(r) === who;
  }
  return assetAccount(ref) === who;
}

/**
 * Inside a tenant (an account's run, a visitor's price check), what a run may read: a data: URI (the server makes these;
 * the run route refuses them from accounts) and the tenant's own stored files. A link is refused (the server never
 * fetches one for an account); a file that isn't the tenant's own reads exactly as one that is gone. Throws a RefError.
 */
export function guardRef(ref: string): void {
  if (!tenant() || ref.startsWith("data:")) return;
  // Fuobe's published example inputs: an exact listed path, the same for everyone (example-files.ts).
  if (isExampleRef(ref)) return;
  if (/^https?:\/\//i.test(ref)) throw new RefError(LINK_INPUT_MESSAGE, 403);
  if (!ownsRef(ref)) throw new RefError(GONE_MESSAGE, 404);
}

declare global {
  var __fuobeStoredFacts: Map<string, MediaInfo | null> | undefined;
}
const STORED_FACTS_KEPT = 500;
/** The most read of a file's start for its header, and of an MP4's index (moov) inside a tenant and outside. */
const STORED_HEAD_BYTES = 1024 * 1024;
const TENANT_MOOV_BYTES = 8 * 1024 * 1024;
const OWNER_MOOV_BYTES = 64 * 1024 * 1024;

/**
 * What a stored file's header says (length, size, tracks), for a price check or a plan: only the header (and an MP4's
 * index) is read, never the whole file, at once and cached by the file's own path, size and time.
 *
 * - null: no such file here, as far as this asker may know. Inside a tenant (a visitor's price check, an account's run)
 *   that is also another's file: it answers like one that is gone, before any cache is looked at.
 * - { info: null }: a file the asker may use whose header says nothing Fuobe reads (WebM…), or, inside a tenant, one
 *   bigger than an upload of its kind may be (never read: the run itself says it is too big).
 *
 * `allContainers` (Split soundtrack): a WebM / Matroska or AVI header is read too, from the same first bytes
 * (media-facts.ts otherHeaderInfo), when the header says nothing else Fuobe reads. Cached apart, so every other caller's
 * answer for those files stays as it was.
 */
export function storedMedia(ref: string, opts: { allContainers?: boolean } = {}): { info: MediaInfo | null } | null {
  // One of Fuobe's published example inputs: its header is read the same way, for everyone (example-files.ts).
  const example = isExampleRef(ref) ? exampleStat(ref) : null;
  const rel = example ? `example:${ref}` : filesRel(ref);
  if (rel === null) return null;
  if (!example && tenant() && !ownsRef(ref, rel)) return null;
  let st: { size: number; mtimeMs: number } | null;
  try {
    st = example ? { size: example.bytes, mtimeMs: example.mtimeMs } : storedStat(rel);
  } catch {
    return null;
  }
  if (!st) return null;
  if (tenant() && st.size > accountInputLimit(contentTypeFor(rel)).bytes) return { info: null };
  // Noted as it was stored in S3-compatible storage: nothing is read, and nothing waits for the storage.
  const known = example ? null : knownFacts(rel, st);
  if (known) return { info: opts.allContainers ? known.mediaAll : known.media };
  const cache = (globalThis.__fuobeStoredFacts ??= new Map());
  const key = `${rel}:${st.size}:${st.mtimeMs}${opts.allContainers ? ":all" : ""}`;
  if (cache.has(key)) return { info: cache.get(key) ?? null };
  let info: MediaInfo | null = null;
  try {
    const file = example ? exampleOpen(example.abs) : openStored(rel);
    if (!file) return null;
    try {
      const read = file.read;
      info = probeMediaRangesSync(read, st.size, { headBytes: STORED_HEAD_BYTES, maxMoov: tenant() ? TENANT_MOOV_BYTES : OWNER_MOOV_BYTES });
      if (!info && opts.allContainers) {
        try {
          info = otherHeaderInfo(read(0, Math.min(st.size, STORED_HEAD_BYTES)));
        } catch {
          info = null;
        }
      }
    } finally {
      file.close();
    }
  } catch {
    return null;
  }
  if (cache.size >= STORED_FACTS_KEPT) cache.delete(cache.keys().next().value!);
  cache.set(key, info);
  return { info };
}

/** The stored files a request's inputs name (/api/files/ URLs and asset ids), at most 24. */
function refsIn(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (out.size >= 24 || depth > 6) return out;
  if (typeof value === "string") {
    if (value.startsWith("/api/files/") || /^[\w-]{6,40}$/.test(value)) out.add(value);
  } else if (Array.isArray(value)) for (const v of value) refsIn(v, out, depth + 1);
  else if (value && typeof value === "object") for (const v of Object.values(value)) refsIn(v, out, depth + 1);
  return out;
}

/**
 * For a request about to check or price a run, before those checks: the first bytes and the header facts of its input
 * files that are kept in S3-compatible storage, and whose facts weren't noted as they were stored there (one put in the
 * bucket another way), are fetched now, without holding up the server, so the checks that
 * follow (localHead, storedMedia) find them in memory. With every file on this disk it does nothing, and reads nothing.
 * It never fails a request: a file it can't fetch is left to the check itself.
 */
export async function warmInputs(inputs: unknown): Promise<void> {
  if (allOnDisk()) return;
  for (const ref of refsIn(inputs)) {
    try {
      if (isExampleRef(ref)) continue;
      const rel = ref.startsWith("/api/files/") ? filesRel(ref) : getAsset(ref)?.relPath;
      if (!rel || (tenant() && !ownsRef(ref, rel))) continue;
      // Its header's facts were noted as it was stored: the checks read those, and nothing needs fetching.
      const st = storedStat(rel);
      if (st && knownFacts(rel, st)) continue;
      const head = await warmStored(rel);
      if (head) await warmFacts(rel, head);
    } catch {}
  }
}

/** storedMedia's answer for a file in S3-compatible storage, worked out ahead from the same reads, fetched without holding up the server. */
async function warmFacts(rel: string, head: Buffer): Promise<void> {
  const st = storedStat(rel);
  if (!st || (tenant() && st.size > accountInputLimit(contentTypeFor(rel)).bytes)) return;
  const cache = (globalThis.__fuobeStoredFacts ??= new Map());
  // As storedMedia names it: by the file's path with forward slashes.
  const key = `${storedKey(rel)}:${st.size}:${st.mtimeMs}`;
  if (cache.has(key)) return;
  const have: { start: number; data: Buffer }[] = [{ start: 0, data: head }];
  // The header reader asks for a few ranges, each from what the one before said: it is run on what is here so far,
  // and the first range it lacks is fetched, until it lacks none.
  for (let round = 0; round < 12; round++) {
    let lacks: { start: number; end: number } | null = null;
    const read = (start: number, end: number): Buffer => {
      end = Math.min(end, st.size);
      if (end <= start) return Buffer.alloc(0);
      const hit = have.find((h) => h.start <= start && end <= h.start + h.data.length);
      if (hit) return hit.data.subarray(start - hit.start, end - hit.start);
      lacks ??= { start, end };
      throw new Error("not fetched yet");
    };
    const info = probeMediaRangesSync(read, st.size, { headBytes: STORED_HEAD_BYTES, maxMoov: tenant() ? TENANT_MOOV_BYTES : OWNER_MOOV_BYTES });
    let all = info;
    if (!info && !lacks) {
      try {
        all = otherHeaderInfo(read(0, Math.min(st.size, STORED_HEAD_BYTES)));
      } catch {
        all = null;
      }
    }
    const next = lacks as { start: number; end: number } | null;
    if (!next) {
      for (const [k, v] of [[key, info], [`${key}:all`, all]] as const) {
        if (cache.size >= STORED_FACTS_KEPT) cache.delete(cache.keys().next().value!);
        cache.set(k, v);
      }
      return;
    }
    have.push({ start: next.start, data: await readStoredRange(rel, next.start, Math.min(st.size, Math.max(next.end, next.start + 64 * 1024))) });
  }
}

/** One of the published example inputs (a file of the app itself, not a stored one), open for reads at once. */
function exampleOpen(abs: string): { read: (start: number, end: number) => Buffer; close: () => void } {
  const fd = fs.openSync(/*turbopackIgnore: true*/ abs, "r");
  return {
    read: (start, end) => {
      const buf = Buffer.alloc(Math.max(0, end - start));
      return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start));
    },
    close: () => fs.closeSync(fd),
  };
}

export function toDataUri(data: Buffer, contentType: string): string {
  return `data:${contentType};base64,${data.toString("base64")}`;
}
