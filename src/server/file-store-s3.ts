import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { nanoid } from "nanoid";
import { contentTypeFor } from "./content-types";
import { DATA_DIR, db } from "./db";
import { deleteObject, getObject, headObject, listObjects, prepare, putObject, s3Config, S3Error, type S3Config } from "./s3";
import { factsOfFile, parseFacts, type StoredFacts } from "./stored-facts";
import { requestSync, SyncTimeout } from "./sync-http";

/**
 * Stored files in S3-compatible storage (one of the two places of file-store.ts). A file is named by its key: its path
 * under the files folder with forward slashes.
 *
 * - A write lands in the outbox folder (data/outbox) at once, with a row in storage_ops; it is then sent, checked by
 *   size and sha-256, recorded in storage_objects and taken out of the outbox. Until then it is read from the outbox.
 * - A delete is a row in storage_ops too: the file reads as gone from that moment, and its object is deleted right after.
 * - storage_objects says what the storage holds (size and time), so a size check never waits for the network.
 */

export class StorageSetupError extends Error {}

export const NOT_CONNECTED = "S3-compatible storage isn't connected yet. Set FUOBE_S3_ENDPOINT, FUOBE_S3_BUCKET, FUOBE_S3_KEY_ID and FUOBE_S3_SECRET, then start Fuobe again.";

function config(): S3Config {
  const cfg = s3Config();
  if (!cfg) throw new StorageSetupError(NOT_CONNECTED);
  return cfg;
}

export interface Facts {
  size: number;
  mtimeMs: number;
}

export const missing = (key: string): NodeJS.ErrnoException => Object.assign(new Error(`ENOENT: no such file or directory, open '${key}'`), { code: "ENOENT" });
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

export function outboxDir(): string {
  const dir = path.join(DATA_DIR, "outbox");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface OpRow {
  rel: string;
  op: "put" | "delete";
  file: string | null;
  seq: number;
  tries: number;
  next_at: number;
}
interface ObjectRow {
  size: number;
  mtime_ms: number;
  sha256: string | null;
}

const opRow = (key: string) => db().prepare("SELECT rel, op, file, seq, tries, next_at FROM storage_ops WHERE rel = ?").get(key) as OpRow | undefined;
const objectRow = (key: string) => db().prepare("SELECT size, mtime_ms, sha256 FROM storage_objects WHERE rel = ?").get(key) as ObjectRow | undefined;

/** Where a key's bytes are now: a file waiting in the outbox, an object in the storage, or nowhere. */
type Found = { where: "outbox"; file: string } | { where: "remote"; size: number; mtimeMs: number; sha256: string | null } | null;

function find(key: string): Found {
  const op = opRow(key);
  if (op) return op.op === "put" && op.file ? { where: "outbox", file: path.join(outboxDir(), op.file) } : null;
  const o = objectRow(key);
  return o ? { where: "remote", size: Number(o.size), mtimeMs: Number(o.mtime_ms), sha256: o.sha256 } : null;
}

/** Read through `find`, once more when an outbox file left for the storage in between. */
function located<T>(key: string, read: (f: NonNullable<Found>) => T): T | null {
  for (let i = 0; ; i++) {
    const f = find(key);
    if (!f) return null;
    try {
      return read(f);
    } catch (e) {
      if (f.where !== "outbox" || !isMissing(e) || i >= 2) throw e;
    }
  }
}

export function s3StatSync(key: string): Facts | null {
  return located(key, (f) => {
    if (f.where === "remote") return { size: f.size, mtimeMs: f.mtimeMs };
    const st = fs.statSync(f.file);
    return { size: st.size, mtimeMs: st.mtimeMs };
  });
}

// ---------------------------------------------------------------------------
// Writes and deletes

/**
 * Note a write or a delete of a key for the carrier. A process that has a request for this key on its way keeps its
 * hold on the key (claim): it alone sends what is noted here next, after that request ended, so the newest change of
 * a key is always the last one the storage gets.
 */
function enqueue(key: string, op: "put" | "delete", file: string | null): void {
  const prev = db()
    .transaction(() => {
      const before = opRow(key);
      const now = Date.now();
      db()
        .prepare(
          `INSERT INTO storage_ops (rel, op, file, seq, at, tries, next_at, claim, claim_until) VALUES (?, ?, ?, ?, ?, 0, 0, NULL, NULL)
           ON CONFLICT(rel) DO UPDATE SET op = excluded.op, file = excluded.file, seq = excluded.seq, at = excluded.at, tries = 0, next_at = 0`,
        )
        .run(key, op, file, (before?.seq ?? 0) + 1, now);
      if (op === "delete") db().prepare("DELETE FROM storage_objects WHERE rel = ?").run(key);
      return before;
    })
    .immediate();
  if (prev?.file) fs.rmSync(path.join(outboxDir(), prev.file), { force: true });
  kickOps();
}

export function s3PutSync(key: string, data: Buffer): void {
  const name = nanoid(20);
  fs.writeFileSync(path.join(outboxDir(), name), data);
  enqueue(key, "put", name);
}

/** A file already on this disk (the scratch folder) becomes the key's bytes: moved into the outbox, not copied. */
export function s3AdoptSync(key: string, from: string): void {
  const name = nanoid(20);
  fs.renameSync(from, path.join(outboxDir(), name));
  enqueue(key, "put", name);
}

/**
 * Delete a key. `always`: also when nothing here knows of an object (while files move between places, a copy can
 * be in the storage before it is noted here).
 */
export function s3RemoveSync(key: string, always = false): void {
  if (!always && !opRow(key) && !objectRow(key)) return;
  enqueue(key, "delete", null);
}

/** The top folders stored files are kept under (storage.ts names them). Nothing else in a bucket is taken for a stored file. */
export const TOP_FOLDERS = ["outputs", "uploads"] as const;

/** Whether a key names a stored file: under one of the top folders, with no empty, "." or ".." part. */
export function isStoredKey(key: string): boolean {
  const parts = key.split("/");
  return parts.length > 1 && (TOP_FOLDERS as readonly string[]).includes(parts[0]) && parts.every((p) => p !== "" && p !== "." && p !== "..");
}

// ---------------------------------------------------------------------------
// Reads

export const HEAD_BYTES = 1024 * 1024;

declare global {
  /**
   * The first bytes of the files read last, by key, size and time (one map for the whole server): each with the time
   * until which it is kept whatever else comes (a request's read-ahead, until its checks have run).
   */
  var __fuobeStoredHeads: Map<string, { head: Buffer; pinnedUntil: number }> | undefined;
}
const heads = () => (globalThis.__fuobeStoredHeads ??= new Map());
/** The bytes of first bytes kept; past it the oldest go, except those pinned (up to HEADS_MOST_BYTES). */
const HEADS_KEPT_BYTES = 64 * 1024 * 1024;
const HEADS_MOST_BYTES = 256 * 1024 * 1024;
/** How long a read-ahead is kept for the checks it was fetched for. */
const HEAD_PIN_MS = 60_000;

/** Keep a file's first bytes; `pin`: a read-ahead, kept for HEAD_PIN_MS whatever else is read meanwhile. */
function keepHead(id: string, head: Buffer, pin = false): void {
  const kept = heads();
  kept.delete(id);
  kept.set(id, { head, pinnedUntil: pin ? Date.now() + HEAD_PIN_MS : 0 });
  let bytes = 0;
  for (const k of kept.values()) bytes += k.head.length;
  const now = Date.now();
  // Oldest first; a pinned one goes only when even the pinned ones are past the most kept.
  for (const [k, v] of kept) {
    if (bytes <= HEADS_KEPT_BYTES) break;
    if (k === id || (v.pinnedUntil > now && bytes <= HEADS_MOST_BYTES)) continue;
    kept.delete(k);
    bytes -= v.head.length;
  }
}

const headOf = (id: string): Buffer | undefined => heads().get(id)?.head;

/**
 * Fetch the first bytes of a key the storage holds, without holding up the server, so a read of the file's start that
 * is waited for (s3OpenSync) finds them in memory. Gives those bytes; null for a file in the outbox (it is on this
 * disk), an empty one, or one that isn't there.
 */
export async function s3Warm(key: string): Promise<Buffer | null> {
  const f = find(key);
  if (!f || f.where !== "remote" || !f.size) return null;
  const id = `${key}:${f.size}:${f.mtimeMs}`;
  let head = headOf(id);
  if (!head) head = await collect(s3Stream(key, { start: 0, end: Math.min(f.size, HEAD_BYTES) - 1 }));
  // Kept (again) for the checks it was fetched for.
  keepHead(id, head, true);
  return head;
}

/** The most a read that is waited for asks of the storage in one request, so a slow link stays within the time limit. */
const SYNC_PART = 1024 * 1024;

function rangeOnce(key: string, start: number, end: number): Buffer {
  const a = requestSync(prepare(config(), "GET", key, { headers: { range: `bytes=${start}-${end - 1}` } }), { maxBytes: end - start + 1024 });
  if (a.status === 404) throw missing(key);
  if (a.status === 416) return Buffer.alloc(0);
  if (a.status !== 206 && a.status !== 200) throw new S3Error(`Reading a file: the storage answered ${a.status}`, a.status);
  return a.status === 200 ? a.body.subarray(start, end) : a.body;
}

/**
 * The bytes from `start` up to `end` (not included), waited for: a part of at most 1 MiB at a time, each within 3 s, and
 * asked once more when the storage couldn't be reached or had trouble of its own (never when it was too slow: then the
 * read fails, and reads that wait are refused for a moment, sync-http.ts). Only for the start of a file whose facts
 * weren't noted as it was stored and nothing fetched ahead (s3OpenSync); every other read goes without waiting.
 */
function rangeSync(key: string, start: number, end: number): Buffer {
  const parts: Buffer[] = [];
  for (let at = start; at < end; ) {
    const to = Math.min(end, at + SYNC_PART);
    let got: Buffer;
    try {
      got = rangeOnce(key, at, to);
    } catch (e) {
      if (isMissing(e) || e instanceof SyncTimeout || (e instanceof S3Error && e.status < 500)) throw e;
      got = rangeOnce(key, at, to);
    }
    parts.push(got);
    // The end of the file.
    if (got.length < to - at) break;
    at = to;
  }
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}

/**
 * A stored file open for reads at once: `read(start, end)` gives those bytes. Null when there is none. For the start of
 * a file (a picture's size, a clip's header); a whole file is read with s3Read or s3Stream, which never hold up the
 * server.
 */
export function s3OpenSync(key: string): (Facts & { read: (start: number, end: number) => Buffer; close: () => void }) | null {
  return located(key, (f) => {
    if (f.where === "outbox") {
      const fd = fs.openSync(f.file, "r");
      const st = fs.fstatSync(fd);
      return {
        size: st.size,
        mtimeMs: st.mtimeMs,
        read: (start, end) => {
          const buf = Buffer.alloc(Math.max(0, end - start));
          return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start));
        },
        close: () => fs.closeSync(fd),
      };
    }
    const id = `${key}:${f.size}:${f.mtimeMs}`;
    return {
      size: f.size,
      mtimeMs: f.mtimeMs,
      read: (start, end) => {
        end = Math.min(end, f.size);
        if (end <= start) return Buffer.alloc(0);
        let head = headOf(id);
        if (!head && start < HEAD_BYTES) {
          const got = rangeSync(key, 0, Math.max(end, Math.min(f.size, HEAD_BYTES)));
          head = Buffer.from(got.subarray(0, HEAD_BYTES));
          keepHead(id, head);
          if (end <= got.length) return Buffer.from(got.subarray(start, end));
        }
        if (head && end <= head.length) return Buffer.from(head.subarray(start, end));
        return rangeSync(key, start, end);
      },
      close: () => {},
    };
  });
}

async function collect(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** The key's bytes as a stream (or a range of them, `end` included). Fails with ENOENT when there is none. */
export function s3Stream(key: string, range?: { start: number; end: number }): Readable {
  return Readable.from(
    (async function* () {
      for (let i = 0; ; i++) {
        const f = find(key);
        if (!f) throw missing(key);
        let src: Readable;
        if (f.where === "outbox") {
          const fd = await fs.promises.open(f.file, "r").catch((e) => {
            if (isMissing(e) && i < 2) return null;
            throw e;
          });
          if (!fd) continue;
          src = fd.createReadStream(range);
        } else {
          const got = await getObject(config(), key, range);
          if (!got) throw missing(key);
          src = got.stream;
        }
        try {
          for await (const c of src) yield c as Buffer;
        } finally {
          src.destroy();
        }
        return;
      }
    })(),
    { objectMode: false },
  );
}

export const s3Read = (key: string): Promise<Buffer> => collect(s3Stream(key));

/** The key's bytes written to `dest` on this disk; false when there is none. */
export async function s3Download(key: string, dest: string): Promise<boolean> {
  try {
    await fs.promises.writeFile(dest, s3Stream(key));
    return true;
  } catch (e) {
    await fs.promises.rm(dest, { force: true });
    if (isMissing(e)) return false;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Sending the outbox

/** A file's sha-256, CRC-32 and size, from one read of it; with `head`, also its first bytes (up to that many). */
export interface Hashed {
  sha256: string;
  crc32: number;
  size: number;
  head?: Buffer;
}

export function hashStream(stream: Readable, o: { head?: number } = {}): Promise<Hashed> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let crc = 0;
    let size = 0;
    const first: Buffer[] = [];
    let kept = 0;
    stream.on("data", (c: Buffer) => {
      hash.update(c);
      crc = zlib.crc32(c, crc);
      size += c.length;
      if (o.head && kept < o.head) {
        const part = c.subarray(0, o.head - kept);
        first.push(Buffer.from(part));
        kept += part.length;
      }
    });
    stream.on("error", reject);
    stream.on("end", () => resolve({ sha256: hash.digest("hex"), crc32: crc >>> 0, size, ...(o.head && { head: Buffer.concat(first) }) }));
  });
}

export const hashFile = (file: string, o: { head?: number } = {}) => hashStream(fs.createReadStream(file), o);

/**
 * The type a file is kept with in the storage: its own, except a picture that can carry script (SVG), which is kept as
 * plain bytes, so a bucket served directly never runs it. Fuobe itself serves every file with its type from its name.
 */
export const storedType = (key: string): string => {
  const type = contentTypeFor(key);
  return type === "image/svg+xml" ? "application/octet-stream" : type;
};

/**
 * Send a file of this disk as the key's object, with its type, then check what the storage holds by size and sha-256
 * (the one the storage worked out itself, when it gives one back).
 * `hashed`: the file's hashes when the caller has them already (the file is read once more only to send it).
 */
export async function s3Upload(key: string, file: string, hashed?: Hashed): Promise<Hashed> {
  const cfg = config();
  const h = hashed ?? (await hashFile(file));
  await putObject(cfg, key, { file, size: h.size }, h.sha256, storedType(key));
  const head = await headObject(cfg, key, { checksum: true });
  if (!head || head.size !== h.size || head.sha256 !== h.sha256 || (head.checksum !== null && head.checksum !== h.sha256)) throw new Error("The stored copy doesn't match the file");
  return h;
}

/**
 * Note what the storage holds for a key: its size, its time here, its sha-256, its CRC-32 and the facts its header
 * gives (stored-facts.ts), each null when not known.
 */
export function recordObject(key: string, size: number, sha256: string | null, o: { mtimeMs?: number; crc32?: number | null; facts?: StoredFacts | null } = {}): void {
  const mtimeMs = o.mtimeMs ?? Date.now();
  // The facts say which size and time they were worked out for: a row another version of Fuobe changed without them
  // never gives them for its new bytes.
  db()
    .prepare(
      `INSERT INTO storage_objects (rel, size, mtime_ms, sha256, crc32, facts) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(rel) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, sha256 = excluded.sha256, crc32 = excluded.crc32, facts = excluded.facts`,
    )
    .run(key, size, Math.round(mtimeMs), sha256, o.crc32 ?? null, o.facts ? JSON.stringify({ ...o.facts, of: [size, Math.round(mtimeMs)] }) : null);
}

/**
 * The header facts noted for the object a key has now (stored-facts.ts), for that size and time: what a check reads
 * of a file's start, so it never waits for the storage. Null when none are noted, or the key is still on its way (the
 * outbox has its bytes on this disk).
 */
export function s3KnownFacts(key: string, size: number, mtimeMs: number): StoredFacts | null {
  if (opRow(key)) return null;
  const r = db().prepare("SELECT facts FROM storage_objects WHERE rel = ? AND size = ? AND mtime_ms = ?").get(key, size, Math.round(mtimeMs)) as { facts: string | null } | undefined;
  const f = parseFacts(r?.facts) as (StoredFacts & { of?: [number, number] }) | null;
  return f?.of?.[0] === size && f.of[1] === Math.round(mtimeMs) ? f : null;
}

/** The CRC-32 noted for the object a key has now (so a zip reads it once); null when none is noted, or it is still on its way. */
export function s3KnownCrc(key: string, size: number, mtimeMs: number): number | null {
  if (opRow(key)) return null;
  const r = db().prepare("SELECT crc32 FROM storage_objects WHERE rel = ? AND size = ? AND mtime_ms = ?").get(key, size, Math.round(mtimeMs)) as { crc32: number | null } | undefined;
  return r?.crc32 ?? null;
}

/** Forget the CRC-32 noted for a key (it didn't match the bytes read): the next zip works it out again. */
export function s3ForgetCrc(key: string): void {
  db().prepare("UPDATE storage_objects SET crc32 = NULL WHERE rel = ?").run(key);
}

/** Note the CRC-32 of the object a key has, worked out from its bytes, while the object is still the same one. */
export function s3NoteCrc(key: string, size: number, mtimeMs: number, crc32: number): void {
  db().prepare("UPDATE storage_objects SET crc32 = ? WHERE rel = ? AND size = ? AND mtime_ms = ?").run(crc32 >>> 0, key, size, Math.round(mtimeMs));
}

declare global {
  var __fuobeStorageOps: { running: Promise<void> | null; again: boolean; timer: ReturnType<typeof setTimeout> | null; warned: number; id: string } | undefined;
}
const carrier = () => (globalThis.__fuobeStorageOps ??= { running: null, again: false, timer: null, warned: 0, id: nanoid(8) });

const CLAIM_MS = 10 * 60_000;

function warn(message: string): void {
  const c = carrier();
  if (Date.now() - c.warned < 60_000) return;
  c.warned = Date.now();
  console.warn(`[fuobe] Stored files are waiting to reach the storage (they stay readable here, and it is tried again): ${message}`);
}

async function sendOne(row: OpRow): Promise<void> {
  const cfg = config();
  if (row.op === "delete") {
    await deleteObject(cfg, row.rel);
    db().prepare("DELETE FROM storage_ops WHERE rel = ? AND seq = ? AND op = 'delete'").run(row.rel, row.seq);
    return;
  }
  const file = path.join(outboxDir(), row.file!);
  if (!fs.existsSync(file)) {
    // Its bytes were replaced or deleted since: the newer row, if any, has its own turn.
    db().prepare("DELETE FROM storage_ops WHERE rel = ? AND seq = ?").run(row.rel, row.seq);
    return;
  }
  // One read for the hashes and the first bytes, then one to send it. What its header says is worked out here, while its
  // bytes are on this disk, and noted with it.
  const hashed = await hashFile(file, { head: HEAD_BYTES });
  const facts = await factsOfFile(file, hashed.size, hashed.head);
  const sent = await s3Upload(row.rel, file, hashed);
  const at = Date.now();
  const mine = db()
    .transaction(() => {
      // Still this very write: the same turn and the same waiting file (a key deleted and written again starts its turns anew).
      const now = opRow(row.rel);
      if (!now || now.seq !== row.seq || now.file !== row.file) return false;
      recordObject(row.rel, sent.size, sent.sha256, { mtimeMs: at, crc32: sent.crc32, facts });
      db().prepare("DELETE FROM storage_ops WHERE rel = ?").run(row.rel);
      return true;
    })
    .immediate();
  if (!mine) return;
  // A file just made is often read again soon (its size, its header, for the next step of a chain): its first bytes stay
  // at hand, so that read needn't wait for the storage.
  if (sent.head?.length) keepHead(`${row.rel}:${sent.size}:${at}`, sent.head);
  await fs.promises.rm(file, { force: true }).catch(() => {});
}

async function drainOnce(): Promise<void> {
  const c = carrier();
  if (!s3Config()) {
    if (db().prepare("SELECT 1 FROM storage_ops LIMIT 1").get()) warn(NOT_CONNECTED);
    return;
  }
  for (;;) {
    const now = Date.now();
    // Rows nobody holds, rows whose holder is gone (its hold ran out), and this process's own: a key whose request
    // from another process is still on its way is that process's to go on with.
    const free = "(claim IS NULL OR claim_until < ? OR claim = ?)";
    const row = db().prepare(`SELECT rel, op, file, seq, tries, next_at FROM storage_ops WHERE next_at <= ? AND ${free} ORDER BY at LIMIT 1`).get(now, now, c.id) as OpRow | undefined;
    if (!row) return;
    const claimed = db().prepare(`UPDATE storage_ops SET claim = ?, claim_until = ? WHERE rel = ? AND seq = ? AND ${free}`).run(c.id, now + CLAIM_MS, row.rel, row.seq, now, c.id).changes;
    if (!claimed) continue;
    // A long upload keeps its hold.
    const hold = setInterval(() => {
      try {
        db().prepare("UPDATE storage_ops SET claim_until = ? WHERE rel = ? AND claim = ?").run(Date.now() + CLAIM_MS, row.rel, c.id);
      } catch {}
    }, CLAIM_MS / 3);
    hold.unref?.();
    try {
      await sendOne(row);
    } catch (e) {
      const wait = Math.min(5 * 60_000, 1000 * 2 ** Math.min(row.tries, 9));
      db().prepare("UPDATE storage_ops SET tries = tries + 1, next_at = ?, claim = NULL, claim_until = NULL WHERE rel = ? AND seq = ?").run(Date.now() + wait, row.rel, row.seq);
      warn((e as Error).message);
    } finally {
      clearInterval(hold);
    }
  }
}

/** Send what waits in storage_ops, now and again until nothing waits. Safe to call at any time, from any process. */
export function kickOps(): void {
  const c = carrier();
  if (c.running) {
    c.again = true;
    return;
  }
  c.running = (async () => {
    await new Promise((r) => setImmediate(r));
    do {
      c.again = false;
      await drainOnce();
    } while (c.again);
  })()
    .catch((e) => warn((e as Error).message))
    .finally(() => {
      c.running = null;
      try {
        // The next look: when the earliest waiting file is due, or when another process's hold on it ends.
        const next = db().prepare("SELECT MIN(CASE WHEN claim IS NOT NULL AND claim_until > next_at THEN claim_until ELSE next_at END) AS at FROM storage_ops").get() as { at: number | null };
        if (next.at === null || !s3Config()) return;
        if (c.timer) clearTimeout(c.timer);
        c.timer = setTimeout(kickOps, Math.max(250, Math.min(60_000, next.at - Date.now())));
        c.timer.unref?.();
      } catch (e) {
        warn((e as Error).message);
      }
    });
}

/** When nothing more is on its way for now (tests, and the move before it copies a key). */
export async function opsSettled(key?: string): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const c = carrier();
    if (c.running) await c.running;
    const left = key ? opRow(key) : (db().prepare("SELECT rel, next_at FROM storage_ops ORDER BY next_at LIMIT 1").get() as { rel: string; next_at: number } | undefined);
    if (!left) return true;
    if (left.next_at > Date.now() + 50 || !s3Config()) return false;
    kickOps();
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

/** How many writes and deletes are on their way. */
export const opsWaiting = (): number => Number((db().prepare("SELECT COUNT(*) AS n FROM storage_ops").get() as { n: number }).n);

/** Outbox files no row names (a write cut short by a restart), once they are ten minutes old. */
export function sweepOutbox(now = Date.now()): void {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(DATA_DIR, "outbox"));
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(DATA_DIR, "outbox", name);
    try {
      if (now - fs.statSync(file).mtimeMs < 10 * 60_000) continue;
      if (!db().prepare("SELECT 1 FROM storage_ops WHERE file = ?").get(name)) fs.rmSync(file, { force: true });
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// For a move

/**
 * The key's object as the storage has it now (asked, not from the list kept here); null when there is none. With the
 * sha-256 the storage worked out itself (`checksum`), when it gives one; a copy still in the outbox has neither.
 */
export async function s3Facts(key: string): Promise<(Facts & { sha256: string | null; checksum: string | null }) | null> {
  const f = find(key);
  if (f?.where === "outbox") {
    const st = await fs.promises.stat(f.file).catch(() => null);
    if (st) return { size: st.size, mtimeMs: st.mtimeMs, sha256: null, checksum: null };
  }
  if (opRow(key)?.op === "delete") return null;
  return headObject(config(), key, { checksum: true });
}

/** Whether the list kept here has an object for the key (a copy may be in the storage already). */
export const s3Noted = (key: string): boolean => !!db().prepare("SELECT 1 FROM storage_objects WHERE rel = ?").get(key);

/**
 * Every stored key: what waits in the outbox, and the objects under the top folders of the bucket (anything else in
 * a bucket is left alone). Objects found are added to the list kept here.
 */
export async function* s3List(): AsyncGenerator<{ key: string; size: number }> {
  const waiting = new Map((db().prepare("SELECT rel, op, file FROM storage_ops").all() as Pick<OpRow, "rel" | "op" | "file">[]).map((r) => [r.rel, r]));
  for (const r of waiting.values()) {
    if (r.op !== "put" || !r.file || !isStoredKey(r.rel)) continue;
    const st = await fs.promises.stat(path.join(outboxDir(), r.file)).catch(() => null);
    if (st) yield { key: r.rel, size: st.size };
  }
  for (const top of TOP_FOLDERS) {
    for await (const o of listObjects(config(), `${top}/`)) {
      if (!isStoredKey(o.key) || waiting.has(o.key) || opRow(o.key)) continue;
      // An object nothing here knows of (put in the bucket by hand) is taken in, once it is seen to be there still:
      // the list's page may be older than a delete.
      if (!db().prepare("SELECT 1 FROM storage_objects WHERE rel = ?").get(o.key)) {
        if (!(await headObject(config(), o.key)) || opRow(o.key)) continue;
        db().prepare("INSERT OR IGNORE INTO storage_objects (rel, size, mtime_ms, sha256) VALUES (?, ?, ?, NULL)").run(o.key, o.size, Math.round(o.mtimeMs || Date.now()));
      }
      yield { key: o.key, size: o.size };
    }
  }
}

/**
 * Delete the key's object and wait until it is gone. It goes the way every delete goes (after anything of the key
 * that is still on its way), so a request sent earlier can't land after it.
 */
export async function s3RemoveNow(key: string): Promise<void> {
  enqueue(key, "delete", null);
  if (!(await opsSettled(key))) throw new Error("A delete is still on its way to the storage");
}
