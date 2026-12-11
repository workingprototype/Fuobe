import "server-only";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { nanoid } from "nanoid";
import { DATA_DIR, db } from "./db";
import type { StoredFacts } from "./stored-facts";
import { missing, s3AdoptSync, s3Download, s3ForgetCrc, s3KnownCrc, s3KnownFacts, s3NoteCrc, s3OpenSync, s3PutSync, s3Read, s3RemoveSync, s3StatSync, s3Stream, s3Warm } from "./file-store-s3";

/**
 * Where stored files live: every read, write, size check and delete of a stored file (a run's outputs, uploads,
 * thumbnails, previews) goes through here. A file is named by its path under the files folder ("outputs/<day>/<id>.png").
 *
 * Two places hold files:
 * - "disk": the files folder in the data folder. The default.
 * - "s3": S3-compatible storage (file-store-s3.ts).
 *
 * storage_state says which place is in use. While a move between them is under way (storage-move.ts), a file is read
 * from the place in use first and from the other place when it isn't there yet, so every file stays readable; a write or
 * a delete is noted in the move's list, and a delete reaches both places at once.
 */

export const FILES_DIR = path.join(DATA_DIR, "files");

/** Resolve a relative path inside FILES_DIR, refusing traversal. */
export function absolutePath(relPath: string): string {
  const abs = path.resolve(FILES_DIR, relPath);
  if (!abs.startsWith(FILES_DIR + path.sep)) throw new Error("Invalid path");
  return abs;
}

/** A stored file's name in every place: its path under the files folder, with forward slashes. */
export function storedKey(relPath: string): string {
  return path.relative(FILES_DIR, absolutePath(relPath)).split(path.sep).join("/");
}

/** A scratch folder next to the files folder (same file system, so a file can be moved in from it; never served). */
export function scratchDir(): string {
  const dir = path.join(DATA_DIR, "tmp");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export type Place = "disk" | "s3";
export const otherPlace = (p: Place): Place => (p === "disk" ? "s3" : "disk");

export interface MoveState {
  from: Place;
  to: Place;
  /** copying: files go to the new place. switched: the new place is in use, the old copies remain. removing: the old copies are checked again and removed. */
  phase: "copying" | "switched" | "removing";
  paused: boolean;
  startedAt: number;
  switchedAt?: number;
  /** Why it stopped by itself, in the owner's words. */
  stopped?: string;
}

export interface StorageState {
  active: Place;
  move: MoveState | null;
}

export function storageState(): StorageState {
  const row = db().prepare("SELECT active, move_json FROM storage_state WHERE id = 1").get() as { active: string; move_json: string | null } | undefined;
  if (!row) return { active: "disk", move: null };
  let move: MoveState | null = null;
  try {
    move = row.move_json ? (JSON.parse(row.move_json) as MoveState) : null;
  } catch {}
  return { active: row.active === "s3" ? "s3" : "disk", move };
}

export function saveStorageState(s: StorageState): void {
  db()
    .prepare("INSERT INTO storage_state (id, active, move_json, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET active = excluded.active, move_json = excluded.move_json, updated_at = excluded.updated_at")
    .run(s.active, s.move ? JSON.stringify(s.move) : null, Date.now());
}

/** The places a file is looked for in, in order: the one in use, then the other while a move is under way. */
function readPlaces(s: StorageState = storageState()): Place[] {
  return s.move ? [s.active, otherPlace(s.active)] : [s.active];
}

export interface StoredStat {
  size: number;
  mtimeMs: number;
}

export interface OpenStored extends StoredStat {
  /** The bytes from `start` up to `end` (not included); fewer at the end of the file. */
  read: (start: number, end: number) => Buffer;
  close: () => void;
}

// ---------------------------------------------------------------------------
// The disk

function diskStat(rel: string): StoredStat | null {
  const abs = absolutePath(rel);
  try {
    const st = fs.statSync(/*turbopackIgnore: true*/ abs);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

function diskOpen(rel: string): OpenStored | null {
  const abs = absolutePath(rel);
  let fd: number;
  try {
    fd = fs.openSync(/*turbopackIgnore: true*/ abs, "r");
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      fs.closeSync(fd);
      return null;
    }
    return {
      size: st.size,
      mtimeMs: st.mtimeMs,
      read: (start, end) => {
        const buf = Buffer.alloc(Math.max(0, end - start));
        return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start));
      },
      close: () => fs.closeSync(fd),
    };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

function diskPut(rel: string, data: Buffer): void {
  const abs = absolutePath(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}

function diskAdopt(rel: string, from: string): void {
  const abs = absolutePath(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.renameSync(from, abs);
}

/** Written beside the file first, then moved over it. */
function diskReplace(rel: string, data: Buffer): void {
  const abs = absolutePath(rel);
  const next = `${abs}.${nanoid(6)}.part`;
  try {
    fs.writeFileSync(next, data);
    fs.renameSync(next, abs);
  } finally {
    fs.rmSync(next, { force: true });
  }
}

const statAt = (place: Place, rel: string): StoredStat | null => (place === "disk" ? diskStat(rel) : s3StatSync(storedKey(rel)));

/**
 * `unknownToo`: while files move between places, a copy can be in the storage before anything here knows of it, so
 * the delete is sent there all the same.
 */
function removeAt(place: Place, rel: string, unknownToo = false): void {
  if (place === "disk") fs.rmSync(absolutePath(rel), { force: true });
  else s3RemoveSync(storedKey(rel), unknownToo && !!storageState().move);
}

/** The first place that has the file now. */
function placeOf(rel: string): Place | null {
  for (const p of readPlaces()) if (statAt(p, rel)) return p;
  return null;
}

// ---------------------------------------------------------------------------
// Reads

/** A stored file's size and time, or null when there is no such file. */
export function storedStat(rel: string): StoredStat | null {
  for (const p of readPlaces()) {
    const st = statAt(p, rel);
    if (st) return st;
  }
  return null;
}

export const storedExists = (rel: string): boolean => storedStat(rel) !== null;

/** A stored file open for reads at once (the start of a picture, a clip's header). Close it after. Null when there is none. */
export function openStored(rel: string): OpenStored | null {
  for (const p of readPlaces()) {
    const f = p === "disk" ? diskOpen(rel) : s3OpenSync(storedKey(rel));
    if (f) return f;
  }
  return null;
}

/** Whether every stored file is on this disk (as on a new install): none is in S3-compatible storage, or on its way to or from it. */
export function allOnDisk(): boolean {
  const s = storageState();
  return s.active === "disk" && !s.move;
}

/**
 * Before reads of a file's start that are waited for (openStored): for a file in S3-compatible storage, its first
 * bytes (up to 1 MiB) are fetched now, without holding up the server, and given back. A file on this disk needs
 * nothing: nothing is read, and the answer is null.
 */
export async function warmStored(rel: string): Promise<Buffer | null> {
  return placeOf(rel) === "s3" ? s3Warm(storedKey(rel)) : null;
}

/** The bytes from `start` up to `end` (not included) of a stored file, without holding up the server. */
export async function readStoredRange(rel: string, start: number, end: number): Promise<Buffer> {
  if (end <= start) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  for await (const c of streamStored(rel, { start, end: end - 1 })) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** The file's own path when it is on this disk now (to move it elsewhere on the disk); null when it is in the storage, or gone. */
export function storedOnDisk(rel: string): string | null {
  return placeOf(rel) === "disk" ? absolutePath(rel) : null;
}

/**
 * A whole stored file read at once, when it is on this disk. Null when it is in S3-compatible storage: read that one
 * with readStored, which never holds up the server. Throws (ENOENT) when there is no such file.
 */
export function readOnDiskSync(rel: string): Buffer | null {
  const place = placeOf(rel);
  if (place === "s3") return null;
  return fs.readFileSync(absolutePath(rel));
}

/**
 * A stored file's CRC-32 when the place it is in knows it already (S3-compatible storage notes it as a file is stored),
 * for the size and time it has now; null otherwise.
 */
export function knownCrc(rel: string, st: StoredStat): number | null {
  return placeOf(rel) === "s3" ? s3KnownCrc(storedKey(rel), st.size, st.mtimeMs) : null;
}

/** Forget a stored file's noted CRC-32 (its bytes didn't match it). */
export function forgetCrc(rel: string): void {
  if (placeOf(rel) === "s3") s3ForgetCrc(storedKey(rel));
}

/**
 * What a stored file's header says (its first bytes, a picture's size, a clip's facts: stored-facts.ts), when the place
 * it is in noted them as it was stored (S3-compatible storage does), for the size and time it has now; null otherwise.
 */
export function knownFacts(rel: string, st: StoredStat): StoredFacts | null {
  return placeOf(rel) === "s3" ? s3KnownFacts(storedKey(rel), st.size, st.mtimeMs) : null;
}

/** Note a stored file's CRC-32, worked out from its bytes, for the size and time it had (S3-compatible storage only). */
export function noteCrc(rel: string, st: StoredStat, crc32: number): void {
  if (placeOf(rel) === "s3") s3NoteCrc(storedKey(rel), st.size, st.mtimeMs, crc32);
}

/** A whole stored file, without holding up the server. Rejects (ENOENT) when there is none. */
export function readStored(rel: string): Promise<Buffer> {
  const place = placeOf(rel);
  if (place === "s3") return s3Read(storedKey(rel));
  return fs.promises.readFile(absolutePath(rel));
}

/** A stored file's bytes as a stream, or a range of them (`end` included). A file that is gone fails the read. */
export function streamStored(rel: string, range?: { start: number; end: number }): Readable {
  const place = placeOf(rel);
  if (place === "s3") return s3Stream(storedKey(rel), range);
  return fs.createReadStream(absolutePath(rel), range);
}

/**
 * A stored file as a path on this disk, for a tool that reads a path (ffmpeg, a script). On the disk it is the file
 * itself: read it, never change it. From S3-compatible storage it is a copy in the scratch folder, there until
 * `release()`. Rejects (ENOENT) when there is no such file.
 */
export async function localFile(rel: string): Promise<{ path: string; release: () => void }> {
  const place = placeOf(rel);
  if (place !== "s3") {
    const abs = absolutePath(rel);
    if (!place) throw missing(abs);
    return { path: abs, release: () => {} };
  }
  const copy = path.join(scratchDir(), `stored-${nanoid(12)}${path.extname(rel).slice(0, 8)}`);
  if (!(await s3Download(storedKey(rel), copy))) throw missing(rel);
  return { path: copy, release: () => fs.rmSync(copy, { force: true }) };
}

/** Run `fn` with the stored file as a path on this disk (localFile), and give the copy back after. */
export async function withLocalFile<T>(rel: string, fn: (file: string) => T | Promise<T>): Promise<T> {
  const local = await localFile(rel);
  try {
    return await fn(local.path);
  } finally {
    local.release();
  }
}

// ---------------------------------------------------------------------------
// Writes and deletes

/** While a move is under way: a file written or deleted is noted, so the move carries the change to the other place. */
function noteChange(rel: string, wroteTo: Place, removed: boolean): void {
  const key = storedKey(rel);
  db()
    .transaction(() => {
      const now = storageState();
      if (!now.move) return;
      if (now.active === wroteTo && now.move.phase !== "copying") {
        // The new place has the newest bytes: the old copy of this file is done with (one the move's list names may
        // be there unknown to anything else here).
        if (!removed) removeAt(otherPlace(wroteTo), rel, !!db().prepare("SELECT 1 FROM storage_move_files WHERE rel = ?").get(key));
        db().prepare("DELETE FROM storage_move_files WHERE rel = ?").run(key);
        return;
      }
      db()
        .prepare("INSERT INTO storage_move_files (rel, state, seq) VALUES (?, 'pending', 1) ON CONFLICT(rel) DO UPDATE SET state = 'pending', seq = seq + 1, tries = 0, note = NULL")
        .run(key);
    })
    .immediate();
}

function change(rel: string, apply: (place: Place) => void, removed = false): void {
  const s = storageState();
  apply(s.active);
  if (!s.move) return;
  // A delete reaches both places at once.
  if (removed) removeAt(otherPlace(s.active), rel, true);
  noteChange(rel, s.active, removed);
}

/** Store `data` as the file `rel`. */
export function putStored(rel: string, data: Buffer): void {
  change(rel, (p) => (p === "disk" ? diskPut(rel, data) : s3PutSync(storedKey(rel), data)));
}

/** A file already on this disk becomes the stored file `rel`: moved in, not copied. `from` is in scratchDir(). */
export function adoptStored(rel: string, from: string): void {
  change(rel, (p) => (p === "disk" ? diskAdopt(rel, from) : s3AdoptSync(storedKey(rel), from)));
}

/** A stored file's bytes replaced in place. */
export function replaceStored(rel: string, data: Buffer): void {
  change(rel, (p) => (p === "disk" ? diskReplace(rel, data) : s3PutSync(storedKey(rel), data)));
}

/** Delete a stored file. One that is already gone is fine. */
export function removeStored(rel: string): void {
  change(rel, (p) => removeAt(p, rel, true), true);
}

// ---------------------------------------------------------------------------
// For a move (storage-move.ts)

/**
 * A copy that reached `place` after its file was deleted is removed there, as the delete would have done. In one step:
 * nothing happens when `place` is the place in use, or when the place in use has the file. True when it was removed.
 */
export function dropCopyOfGone(place: Place, rel: string): boolean {
  return db()
    .transaction(() => {
      const now = storageState();
      if (now.active === place || statAt(now.active, rel)) return false;
      if (place === "disk") fs.rmSync(absolutePath(rel), { force: true });
      else s3RemoveSync(storedKey(rel), true);
      return true;
    })
    .immediate();
}

/** Every file under the files folder, by key. Files being written (.part) are left out. */
export function* diskList(dir = FILES_DIR, prefix = "", depth = 0): Generator<{ key: string; size: number }> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const key = prefix ? `${prefix}/${e.name}` : e.name;
    let folder = e.isDirectory();
    let file = e.isFile();
    // A link is what it leads to, as it is for every read.
    if (e.isSymbolicLink()) {
      try {
        const st = fs.statSync(path.join(dir, e.name));
        folder = st.isDirectory();
        file = st.isFile();
      } catch {
        continue;
      }
    }
    if (folder) {
      // Links can lead round in a ring: no stored file is this deep.
      if (depth < 24) yield* diskList(path.join(dir, e.name), key, depth + 1);
    } else if (file && !e.name.endsWith(".part")) {
      try {
        yield { key, size: fs.statSync(path.join(dir, e.name)).size };
      } catch {}
    }
  }
}
