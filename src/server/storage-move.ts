import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { nanoid } from "nanoid";
import { db } from "./db";
import { absolutePath, diskList, dropCopyOfGone, FILES_DIR, saveStorageState, storageState, type MoveState, type Place } from "./file-store";
import { factsOfFile } from "./stored-facts";
import { HEAD_BYTES, hashFile, hashStream, isStoredKey, kickOps, NOT_CONNECTED, opsSettled, opsWaiting, recordObject, s3Facts, s3List, s3Noted, s3RemoveNow, s3Stream, s3Upload, sweepOutbox } from "./file-store-s3";
import { deleteObject, getObject, headObject, putObject, s3Config, S3Error, s3Summary } from "./s3";

/**
 * Moving the stored files between the disk and S3-compatible storage, in the background.
 *
 * 1. copying: every file of the place in use is copied to the other place and checked there by size and sha-256, a few
 *    at once (moveAtOnce). Files written, changed or deleted meanwhile are carried too (file-store.ts notes them in
 *    storage_move_files).
 * 2. The switch: once every file is copied and checked, the other place becomes the place in use, in one step. A file
 *    whose check keeps failing stops the move before this, and nothing is switched. With no file to move, the move ends
 *    there.
 * 3. switched: the old copies remain. When the owner asks, each is checked once more against the file in use, by size
 *    and sha-256 (bytesAt: a copy on this disk is read and hashed; S3-compatible storage gives the sha-256 its copy was
 *    stored and checked with), and only then removed. A copy that isn't proven the same as the file in use is kept.
 *
 * Its state is in the database, so it goes on after a restart; one process works at it at a time (a lease). It can be
 * paused and resumed, and a move back the other way works the same way.
 *
 * Only stored files are moved: the files under the top folders (outputs, uploads). Anything else found in a place is
 * left where it is.
 */

export class MoveError extends Error {}

class CheckFailed extends Error {}

/** This process no longer has the move, or the move is no longer what it was when this piece of work began. */
class Lost extends Error {}

const ALREADY: Record<Place, string> = { disk: "Your files are on this disk already.", s3: "Your files are in S3-compatible storage already." };

declare global {
  var __fuobeStorageMove: { id: string; running: Promise<void> | null; timer: ReturnType<typeof setTimeout> | null; stop: boolean; lost?: boolean } | undefined;
  /** Tests only: called before each file of a move is carried. */
  var __fuobeStorageMoveStep: ((key: string) => void | Promise<void>) | undefined;
  /** Tests only: how long a process keeps the move before another may take it over. */
  var __fuobeStorageLeaseMs: number | undefined;
}

const runner = () => (globalThis.__fuobeStorageMove ??= { id: nanoid(10), running: null, timer: null, stop: false });
const leaseMs = () => globalThis.__fuobeStorageLeaseMs ?? 30_000;

// ---------------------------------------------------------------------------
// Status

export interface StorageStatus {
  /** Where files are read from and written to. */
  active: Place;
  s3: ReturnType<typeof s3Summary>;
  /** Writes and deletes on their way to the storage. */
  waiting: number;
  move: (MoveState & { files: number; filesDone: number; filesToCheck: number; bytes: number; bytesDone: number }) | null;
}

export function storageStatus(): StorageStatus {
  const s = storageState();
  let move: StorageStatus["move"] = null;
  if (s.move) {
    const c = db()
      .prepare(
        `SELECT COUNT(*) AS files, COALESCE(SUM(state = 'done'), 0) AS done, COALESCE(SUM(state = 'failed'), 0) AS failed,
         COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(CASE WHEN state = 'done' THEN size ELSE 0 END), 0) AS bytesDone FROM storage_move_files WHERE state != 'stale'`,
      )
      .get() as { files: number; done: number; failed: number; bytes: number; bytesDone: number };
    move = { ...s.move, files: Number(c.files), filesDone: Number(c.done), filesToCheck: Number(c.failed), bytes: Number(c.bytes), bytesDone: Number(c.bytesDone) };
  }
  return { active: s.active, s3: s3Summary(), waiting: opsWaiting(), move };
}

// ---------------------------------------------------------------------------
// One place's files, asked directly

/**
 * A copy's size, time and sha-256s, as its place gives them: on this disk none (the bytes are read to know it); in
 * S3-compatible storage the one recorded with it (`sha256`, Fuobe's own note) and the one the storage worked out itself
 * (`checksum`), when it gives one.
 */
type Facts = { size: number; mtimeMs: number; sha256: string | null; checksum?: string | null };

async function factsAt(place: Place, key: string): Promise<Facts | null> {
  if (place === "s3") return s3Facts(key);
  const st = await fs.promises.stat(absolutePath(key)).catch(() => null);
  return st?.isFile() ? { size: st.size, mtimeMs: st.mtimeMs, sha256: null } : null;
}

/**
 * A copy's size and sha-256, to compare two copies by. On this disk the copy is read and hashed. In S3-compatible
 * storage, the sha-256 the storage worked out itself from the bytes it received, as it gives it now (`facts.checksum`):
 * never one only Fuobe noted. When the storage gives none, the copy is read from there and hashed in full.
 */
async function bytesAt(place: Place, key: string, facts: Facts): Promise<{ size: number; sha256: string }> {
  if (place === "disk") return hashFile(absolutePath(key));
  if (facts.checksum) return { size: facts.size, sha256: facts.checksum };
  return hashStream(s3Stream(key));
}

/** How many files a move copies, and checks before removing, at once: FUOBE_S3_MOVE_AT_ONCE, 1 to 16 (4 when not set). */
export function moveAtOnce(): number {
  const n = Number(process.env.FUOBE_S3_MOVE_AT_ONCE);
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : 4;
}

/** Run `lane` moveAtOnce() times at once, until each has returned. The first error of any is thrown after that (`stop` tells the others). */
async function inLanes(lane: () => Promise<void>, stop: () => void): Promise<void> {
  let failed: { e: unknown } | null = null;
  await Promise.all(
    Array.from({ length: moveAtOnce() }, () =>
      lane().catch((e: unknown) => {
        failed ??= { e };
        stop();
      }),
    ),
  );
  if (failed) throw (failed as { e: unknown }).e;
}

async function removeAt(place: Place, key: string): Promise<void> {
  if (place === "s3") return s3RemoveNow(key);
  const abs = absolutePath(key);
  await fs.promises.rm(abs, { force: true });
  // The day's folder, once it is empty.
  for (let dir = path.dirname(abs); dir.startsWith(FILES_DIR + path.sep); dir = path.dirname(dir)) {
    try {
      await fs.promises.rmdir(dir);
    } catch {
      break;
    }
  }
}

async function* listAt(place: Place): AsyncGenerator<{ key: string; size: number }> {
  if (place === "disk") {
    let n = 0;
    for (const f of diskList()) {
      if (isStoredKey(f.key)) yield f;
      // Let requests through while a large folder is read.
      if (++n % 200 === 0) await new Promise((r) => setImmediate(r));
    }
    return;
  }
  for await (const f of s3List()) {
    // Only what is under the top folders is a stored file (not the connection's test file, nor a key that names a folder).
    if (!isStoredKey(f.key)) continue;
    try {
      absolutePath(f.key);
    } catch {
      continue;
    }
    yield f;
  }
}

/**
 * Copy one file to the other place and check it there by size and sha-256. Null: it changed meanwhile, to do again.
 * `sure` is asked right before anything is written (it throws when the move is no longer this process's to work at).
 */
async function copy(to: Place, key: string, src: Facts, sure: () => void): Promise<{ size: number; sha256: string } | null> {
  if (to === "s3") {
    const file = absolutePath(key);
    // Anything of this key still on its way to the storage goes first, so nothing older lands after the copy.
    if (!(await opsSettled(key))) throw new Error("Earlier changes are still on their way to the storage");
    const cfg = s3Config();
    if (!cfg) throw new MoveError(NOT_CONNECTED);
    // One read for its hashes and its first bytes; it is read once more only to send it. What its header says is worked
    // out here, while it is on this disk, and noted with it, so a check never waits for the storage.
    const local = await hashFile(file, { head: HEAD_BYTES });
    const facts = await factsOfFile(file, local.size, local.head);
    // A copy the list here knows of (an earlier move's) is asked about first, and not sent again when it is the same.
    // Any other file is sent at once: nothing is asked for a file the storage doesn't have (some stores close the
    // connection after such an answer).
    const there = s3Noted(key) ? await headObject(cfg, key, { checksum: true }) : null;
    let sent = local;
    if (!there || there.size !== local.size || (there.checksum ?? there.sha256) !== local.sha256) {
      sure();
      sent = await s3Upload(key, file, local).catch(mismatch);
    }
    const after = await fs.promises.stat(file).catch(() => null);
    if (!after || after.size !== src.size || after.mtimeMs !== src.mtimeMs) return null;
    sure();
    recordObject(key, sent.size, sent.sha256, { crc32: sent.crc32, facts });
    return sent;
  }
  const dest = absolutePath(key);
  // What the stored copy's bytes hash to: the storage's own sha-256 when it gives one, else the one recorded with it.
  const proof = src.checksum ?? src.sha256;
  if (proof) {
    const here = await fs.promises.stat(dest).catch(() => null);
    if (here?.isFile() && here.size === src.size && (await hashFile(dest)).sha256 === proof) return { size: src.size, sha256: proof };
  }
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.${nanoid(6)}.part`;
  try {
    const hash = crypto.createHash("sha256");
    let size = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        size += chunk.length;
        done(null, chunk);
      },
    });
    await pipeline(s3Stream(key), count, fs.createWriteStream(part));
    const sha256 = hash.digest("hex");
    if (size !== src.size || (proof && proof !== sha256)) throw new CheckFailed("The copy doesn't match the stored file");
    // What reached the disk, read back.
    const back = await hashFile(part);
    if (back.size !== size || back.sha256 !== sha256) throw new CheckFailed("The copy on the disk doesn't match the stored file");
    sure();
    await fs.promises.rename(part, dest);
    return { size, sha256 };
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => {});
  }
}

/** A copy the storage holds differently from the file sent: a failed check, not a lost connection. */
function mismatch(e: unknown): never {
  if (e instanceof S3Error && e.status !== 400) throw e;
  if (e instanceof S3Error || /doesn't match/.test((e as Error).message)) throw new CheckFailed((e as Error).message);
  throw e;
}

// ---------------------------------------------------------------------------
// The move's list

const LIST_ROW = `INSERT INTO storage_move_files (rel, state, seq, size) VALUES (?, 'pending', 0, ?)
  ON CONFLICT(rel) DO UPDATE SET state = 'pending', seq = seq + 1, size = excluded.size, tries = 0, note = NULL
  WHERE storage_move_files.state = 'done' AND storage_move_files.size IS NOT excluded.size`;

/** Put every file of a place on the list: new ones, and listed ones whose size changed since they were copied. */
async function listInto(place: Place): Promise<number> {
  let added = 0;
  const add = db().prepare(LIST_ROW);
  for await (const f of listAt(place)) added += add.run(f.key, f.size).changes;
  return added;
}

interface MoveRow {
  rel: string;
  seq: number;
  tries: number;
}

type Carried = "done" | "again" | "check-failed";

/** Carry one listed file from the move's old place to its new one (or its deletion). Throws when a place can't be reached. */
async function carry(move: MoveState, row: MoveRow): Promise<Carried> {
  await globalThis.__fuobeStorageMoveStep?.(row.rel);
  const mine = "rel = ? AND seq = ?";
  try {
    const src = await factsAt(move.from, row.rel);
    if (!src) {
      // Deleted since it was listed: gone from the new place too. After the switch the place in use is left alone: a
      // delete cleared both places itself, and what is there now is the file in use.
      if (move.phase === "copying") {
        sure(move);
        await removeAt(move.to, row.rel);
      }
      sure(move);
      db().prepare(`DELETE FROM storage_move_files WHERE ${mine}`).run(row.rel, row.seq);
      return "done";
    }
    let copied: Awaited<ReturnType<typeof copy>> = null;
    let trouble: unknown = null;
    try {
      copied = await copy(move.to, row.rel, src, () => sure(move));
    } catch (e) {
      trouble = e;
    }
    // Deleted while its copy was on the way: a copy that landed after the delete goes too (whatever became of the
    // move meanwhile; the place in use is never touched by this).
    const gone = move.phase === "copying" && (await factsAt(move.from, row.rel).then((f) => !f, () => false));
    if (gone) dropCopyOfGone(move.to, row.rel);
    // (A copy that stopped because its file went is no trouble of the place's.)
    if (trouble && !(gone && (trouble as NodeJS.ErrnoException).code === "ENOENT")) throw trouble;
    if (gone || !copied) return "again";
    sure(move);
    db().prepare(`UPDATE storage_move_files SET state = 'done', size = ?, sha256 = ?, tries = 0, note = NULL WHERE ${mine}`).run(copied.size, copied.sha256, row.rel, row.seq);
    return "done";
  } catch (e) {
    // A check that failed, or this one file's own trouble on the disk (no leave to write it, a folder in its place):
    // the file is tried again after the others, and set aside after three tries. A place that can't be reached is
    // the caller's to count.
    const err = e as NodeJS.ErrnoException;
    const itsOwn = e instanceof CheckFailed || (typeof err.path === "string" && err.code !== "ENOENT");
    if (!itsOwn || e instanceof Lost) throw e;
    sure(move);
    const failed = row.tries + 1 >= 3;
    db().prepare(`UPDATE storage_move_files SET tries = tries + 1, state = ?, note = ? WHERE ${mine}`).run(failed ? "failed" : "pending", (e as Error).message.slice(0, 200), row.rel, row.seq);
    return failed ? "check-failed" : "again";
  }
}

/** Whether this process should stop working at the move: paused, ended, changed, or the server is stopping. */
function halted(move: MoveState): boolean {
  if (runner().stop || runner().lost) return true;
  const now = storageState().move;
  return !now || now.paused || now.phase !== move.phase || now.startedAt !== move.startedAt || now.from !== move.from;
}

/** Stop the move by itself with a sentence for the owner; it goes on with Resume. */
function stopWith(move: MoveState, stopped: string): void {
  db()
    .transaction(() => {
      const s = storageState();
      if (!s.move || s.move.startedAt !== move.startedAt || s.move.phase !== move.phase || !takeLease()) return;
      saveStorageState({ active: s.active, move: { ...s.move, paused: true, stopped } });
    })
    .immediate();
}

const UNREACHABLE = "A place couldn't be reached. Press Resume to go on.";

/** Work through the list's waiting files, a few at once (moveAtOnce). False when it stopped before the end. */
async function carryAll(move: MoveState): Promise<boolean> {
  let stopped = false;
  /** The files being carried now: each is carried by one lane at a time. */
  const busy = new Set<string>();
  const next = () => (db().prepare("SELECT rel, seq, tries FROM storage_move_files WHERE state = 'pending' ORDER BY tries, rel LIMIT ?").all(busy.size + 1) as MoveRow[]).find((r) => !busy.has(r.rel));
  const lane = async (): Promise<void> => {
    /** Troubles reaching a place in a row, in this lane: a short burst that every lane meets at once stops none. */
    let troubles = 0;
    for (;;) {
      if (stopped || halted(move)) {
        stopped = true;
        return;
      }
      const row = next();
      if (!row) return;
      busy.add(row.rel);
      try {
        await carry(move, row);
        troubles = 0;
      } catch (e) {
        if (runner().stop || e instanceof Lost) {
          stopped = true;
          return;
        }
        if (e instanceof MoveError || ++troubles >= 3) {
          if (!stopped) {
            console.warn(`[fuobe] The move of stored files stopped: ${(e as Error).message}`);
            stopWith(move, e instanceof MoveError ? e.message : UNREACHABLE);
          }
          stopped = true;
          return;
        }
        await new Promise((r) => setTimeout(r, 300 * troubles));
      } finally {
        busy.delete(row.rel);
      }
    }
  };
  for (;;) {
    await inLanes(lane, () => (stopped = true));
    if (stopped) return false;
    // A lane stops when every waiting file is in another's hands; one of those may be waiting again now.
    if (!next()) return true;
  }
}

const waitingToCheck = () => Number((db().prepare("SELECT COUNT(*) AS n FROM storage_move_files WHERE state = 'failed'").get() as { n: number }).n);

async function copying(move: MoveState): Promise<void> {
  for (;;) {
    await listInto(move.from);
    if (!(await carryAll(move))) return;
    const failed = waitingToCheck();
    if (failed) {
      stopWith(move, `${failed} ${failed === 1 ? "file" : "files"} couldn't be copied and checked, so nothing was switched. Press Resume to copy ${failed === 1 ? "it" : "them"} again.`);
      return;
    }
    // Anything written past the layer since the first look.
    if (await listInto(move.from)) continue;
    const switched = db()
      .transaction(() => {
        const s = storageState();
        if (!s.move || s.move.phase !== "copying" || s.move.paused || s.move.startedAt !== move.startedAt || !takeLease()) return true;
        if (db().prepare("SELECT 1 FROM storage_move_files WHERE state != 'done' LIMIT 1").get()) return false;
        const files = Number((db().prepare("SELECT COUNT(*) AS n FROM storage_move_files").get() as { n: number }).n);
        // With no file to move there are no old copies either: the move is done at the switch.
        saveStorageState({ active: move.to, move: files ? { ...s.move, phase: "switched", switchedAt: Date.now() } : null });
        log("system", "storage.move_switch", { from: move.from, to: move.to, files });
        return true;
      })
      .immediate();
    if (switched) return;
  }
}

async function removing(move: MoveState): Promise<void> {
  // Files that reached the old place as reads switched go over first.
  if (!(await carryAll(move))) return;
  // Copies a cancelled move made of files that changed since: none is a file in use.
  try {
    for (const r of db().prepare("SELECT rel FROM storage_move_files WHERE state = 'stale'").all() as { rel: string }[]) {
      if (halted(move)) return;
      sure(move);
      await removeAt(move.from, r.rel);
      db().prepare("DELETE FROM storage_move_files WHERE rel = ? AND state = 'stale'").run(r.rel);
    }
  } catch (e) {
    if (e instanceof Lost) return;
    throw e;
  }
  let kept = 0;
  /** Old copies with no file in use, of the kept ones. */
  let alone = 0;
  let stopped = false;
  /** One old copy: checked against the file in use, then removed; or kept, and counted. */
  const one = async (f: { key: string; size: number }): Promise<void> => {
    let inUse = await factsAt(move.to, f.key);
    if (!inUse) {
      // Only the old place has it. A file that belongs in the place in use is one the layer noted (a write that
      // landed here as reads switched): that one is carried over. Anything else stays where it is, and is counted:
      // it is never made a file in use from here.
      const row = db().prepare("SELECT rel, seq, tries FROM storage_move_files WHERE rel = ? AND state = 'pending'").get(f.key) as MoveRow | undefined;
      if (!row) {
        // (Unless it went from here too, just now.)
        if (await factsAt(move.from, f.key)) {
          kept++;
          alone++;
        }
        return;
      }
      if ((await carry(move, row)) !== "done") {
        kept++;
        return;
      }
      inUse = await factsAt(move.to, f.key);
      if (!inUse) return;
    }
    // The second check: both copies by size and sha-256, the one in S3-compatible storage as the storage gives them now
    // (bytesAt). A copy is removed only when both match.
    const old = await factsAt(move.from, f.key);
    if (!old) return;
    const [was, now] = await Promise.all([bytesAt(move.from, f.key, old), bytesAt(move.to, f.key, inUse)]);
    if (was.size !== now.size || was.sha256 !== now.sha256) {
      kept++;
      db().prepare("INSERT INTO storage_move_files (rel, state, seq, size, note) VALUES (?, 'failed', 0, ?, 'differs') ON CONFLICT(rel) DO UPDATE SET state = 'failed', note = 'differs'").run(f.key, f.size);
      return;
    }
    sure(move);
    await removeAt(move.from, f.key);
  };
  const files = listAt(move.from);
  const lane = async (): Promise<void> => {
    /** Troubles reaching a place in a row, in this lane. */
    let troubles = 0;
    for (;;) {
      if (stopped || halted(move)) {
        stopped = true;
        return;
      }
      const got = await files.next();
      if (got.done || stopped) return;
      await globalThis.__fuobeStorageMoveStep?.(got.value.key);
      try {
        await one(got.value);
        troubles = 0;
      } catch (e) {
        if (runner().stop || e instanceof Lost) {
          stopped = true;
          return;
        }
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        if (++troubles >= 3) {
          if (!stopped) {
            console.warn(`[fuobe] Removing the old copies stopped: ${(e as Error).message}`);
            stopWith(move, UNREACHABLE);
          }
          stopped = true;
          return;
        }
        kept++;
      }
    }
  };
  try {
    await inLanes(lane, () => (stopped = true));
  } finally {
    await files.return(undefined);
  }
  if (stopped) return;
  db()
    .transaction(() => {
      const s = storageState();
      if (!s.move || s.move.phase !== "removing" || s.move.startedAt !== move.startedAt || !takeLease()) return;
      log("system", "storage.old_copies_removed", { place: move.from, kept });
      if (kept) {
        saveStorageState({ active: s.active, move: { ...s.move, phase: "switched", paused: false, stopped: keptWords(kept, alone) } });
        return;
      }
      db().prepare("DELETE FROM storage_move_files").run();
      saveStorageState({ active: s.active, move: null });
    })
    .immediate();
}

/** Why old copies are kept, in the owner's words. */
function keptWords(kept: number, alone: number): string {
  const one = kept === 1;
  const why = alone === 0 ? `${one ? "it differs" : "they differ"} from the ${one ? "file" : "files"} in use` : alone === kept ? `${one ? "it has" : "they have"} no file in use` : "they differ from the files in use, or have no file in use";
  return `${kept} old ${one ? "copy is" : "copies are"} kept: ${why}.`;
}

// ---------------------------------------------------------------------------
// The runner

function takeLease(): boolean {
  const now = Date.now();
  return db().prepare("UPDATE storage_state SET runner = ?, runner_until = ? WHERE id = 1 AND (runner IS NULL OR runner = ? OR runner_until < ?)").run(runner().id, now + leaseMs(), runner().id, now).changes > 0;
}

/**
 * Asked right before anything is written to a place or removed from one: in one step, the move is read again and this
 * process's hold on it is renewed. Throws when the move ended, changed its phase or went to another process meanwhile
 * (this process was held up past its lease), so work begun on what the move was never lands on what it is now.
 */
function sure(move: MoveState): void {
  // The server is stopping: nothing more is begun.
  if (runner().stop) throw new Lost("The server is stopping");
  const mine = db()
    .transaction(() => {
      const now = storageState().move;
      return !!now && now.startedAt === move.startedAt && now.phase === move.phase && now.from === move.from && takeLease();
    })
    .immediate();
  if (!mine) throw new Lost("The move of stored files went on elsewhere");
}

/** A row in the admin log (admin_audit) for a step of a move: the places and counts, never a file's name. Never fails the move. */
function log(actor: "owner" | "system", action: string, detail: Record<string, unknown>): void {
  try {
    db()
      .prepare(`INSERT INTO admin_audit (at, actor, token_id, token_name, action, target, detail_json, status) VALUES (?, ?, NULL, NULL, ?, NULL, ?, 200)`)
      .run(Date.now(), actor, action, JSON.stringify(detail));
  } catch (e) {
    console.warn(`[fuobe] Couldn't write the admin log: ${(e as Error).message}`);
  }
}

function hasWork(): boolean {
  const m = storageState().move;
  if (!m || m.paused) return false;
  return m.phase !== "switched" || !!db().prepare("SELECT 1 FROM storage_move_files WHERE state = 'pending' LIMIT 1").get();
}

async function work(): Promise<void> {
  const r = runner();
  if (!hasWork()) return;
  if (!takeLease()) {
    // Another process has it; look again when its lease would have ended.
    later(leaseMs());
    return;
  }
  r.lost = false;
  // Another process took the move over (this one was held up past its lease): the work in hand stops at its next step.
  const beat = setInterval(() => {
    try {
      if (!takeLease()) r.lost = true;
    } catch {}
  }, Math.max(50, leaseMs() / 3));
  try {
    while (!r.stop) {
      if (!takeLease()) {
        later(leaseMs());
        break;
      }
      r.lost = false;
      const move = storageState().move;
      if (!move || move.paused) break;
      if (move.phase === "copying") await copying(move);
      else if (move.phase === "removing") await removing(move);
      else if (!(await carryAll(move)) || !hasWork()) break;
    }
  } finally {
    clearInterval(beat);
    try {
      db().prepare("UPDATE storage_state SET runner = NULL, runner_until = NULL WHERE id = 1 AND runner = ?").run(r.id);
    } catch {}
  }
}

function later(ms: number): void {
  const r = runner();
  if (r.timer) clearTimeout(r.timer);
  r.timer = setTimeout(() => {
    r.timer = null;
    kickMove();
  }, ms);
  r.timer.unref?.();
}

function kickMove(): void {
  const r = runner();
  if (r.running || r.stop) return;
  r.running = work()
    .catch((e) => console.warn(`[fuobe] The move of stored files will go on shortly: ${(e as Error).message}`))
    .finally(() => {
      r.running = null;
      try {
        if (!r.stop && hasWork() && !r.timer) later(5000);
      } catch {}
    });
}

/**
 * At start, and after any change to a move: send what waits for the storage, and go on with a move that is under way.
 * Nothing runs while files stay in one place with nothing waiting.
 */
export function ensureStorageRunner(): void {
  try {
    sweepOutbox();
    if (opsWaiting()) kickOps();
    if (hasWork()) kickMove();
  } catch (e) {
    console.warn(`[fuobe] Stored files: ${(e as Error).message}`);
  }
}

/** Stop working at the move in this process (the server is stopping). Its state stays; the next start goes on. */
export function stopStorageRunner(): void {
  const r = runner();
  r.stop = true;
  if (r.timer) clearTimeout(r.timer);
}

/** When this process has nothing more to do on the move for now (tests, and the command line's wait). */
export async function moveSettled(): Promise<void> {
  for (let i = 0; i < 10_000; i++) {
    const r = runner();
    if (r.running) await r.running;
    else if (!hasWork() || r.stop) return;
    else {
      kickMove();
      await new Promise((res) => setTimeout(res, 10));
    }
  }
}

// ---------------------------------------------------------------------------
// What the owner does

const CHECK_PREFIX = ".fuobe-check-";

/** Store, read back and delete a small test file, so a move starts only on storage that takes all three. */
export async function checkConnection(): Promise<void> {
  const cfg = s3Config();
  if (!cfg) throw new MoveError(NOT_CONNECTED);
  const key = `${CHECK_PREFIX}${nanoid(12)}`;
  const data = Buffer.from(`fuobe ${key}`);
  const sha = crypto.createHash("sha256").update(data).digest("hex");
  try {
    await putObject(cfg, key, { data }, sha);
    const got = await getObject(cfg, key);
    if (!got) throw new Error("the test file wasn't there after it was stored");
    const back = await hashStream(got.stream);
    if (back.sha256 !== sha) throw new Error("the test file came back changed");
    await deleteObject(cfg, key);
  } catch (e) {
    throw new MoveError(`S3-compatible storage isn't ready for the move yet: ${(e as Error).message}. Check FUOBE_S3_ENDPOINT, FUOBE_S3_BUCKET, FUOBE_S3_KEY_ID and FUOBE_S3_SECRET.`);
  }
}

/**
 * Start moving every stored file to `to`. Asked for the place the files are already going to: goes on (resumes).
 * Asked, while copying, for the place the files are in: the copy stops there, and what was copied counts as old copies.
 */
export async function startMove(to: Place): Promise<StorageStatus> {
  const s = storageState();
  if (s.move?.phase === "removing") throw new MoveError("The old copies are being removed. Start a move when that is done.");
  if (s.move?.phase === "copying") {
    if (to === s.move.to) return resumeMove();
    db()
      .transaction(() => {
        const now = storageState();
        if (now.move?.phase !== "copying") return;
        // What was copied and checked is an old copy now. A file that changed or went since its copy was made has a
        // copy that isn't the file in use: it is marked, and goes first when the old copies are removed.
        db().prepare("DELETE FROM storage_move_files WHERE state = 'done'").run();
        db().prepare("UPDATE storage_move_files SET state = 'stale', tries = 0, note = NULL").run();
        log("owner", "storage.move_cancel", { from: now.move.from, to: now.move.to });
        saveStorageState({ active: now.active, move: { from: now.move.to, to: now.move.from, phase: "switched", paused: false, startedAt: now.move.startedAt, switchedAt: Date.now() } });
      })
      .immediate();
    return storageStatus();
  }
  if (to === s.active) throw new MoveError(ALREADY[to]);
  await checkConnection();
  db()
    .transaction(() => {
      const now = storageState();
      if (now.active !== s.active || (now.move && now.move.phase !== "switched")) throw new MoveError("A move started just now. Look again in a moment.");
      db().prepare("DELETE FROM storage_move_files").run();
      saveStorageState({ active: now.active, move: { from: now.active, to, phase: "copying", paused: false, startedAt: Date.now() } });
      log("owner", "storage.move_start", { from: now.active, to });
    })
    .immediate();
  kickMove();
  return storageStatus();
}

function update(change: (m: MoveState) => MoveState | string): StorageStatus {
  db()
    .transaction(() => {
      const s = storageState();
      if (!s.move) throw new MoveError("No move is under way.");
      const next = change(s.move);
      if (typeof next === "string") throw new MoveError(next);
      saveStorageState({ active: s.active, move: next });
    })
    .immediate();
  return storageStatus();
}

export function pauseMove(): StorageStatus {
  return update((m) => ({ ...m, paused: true, stopped: undefined }));
}

export function resumeMove(): StorageStatus {
  const status = update((m) => {
    // Files whose check failed are copied again, while copying only: after the switch a copy that differs is an old
    // copy, which is kept and never written over the file in use.
    if (m.phase === "copying") db().prepare("UPDATE storage_move_files SET state = 'pending', tries = 0, note = NULL WHERE state = 'failed'").run();
    return { ...m, paused: false, stopped: undefined };
  });
  kickMove();
  return storageStatus() ?? status;
}

/** Remove the old copies: each is checked in full against the file in use first. Only after the switch. */
export function removeOldCopies(): StorageStatus {
  const status = update((m) => {
    if (m.phase === "copying") return "The old copies can be removed once the move has switched over.";
    db().prepare("UPDATE storage_move_files SET state = 'done', note = NULL WHERE state = 'failed' AND note = 'differs'").run();
    return { ...m, phase: "removing", paused: false, stopped: undefined };
  });
  kickMove();
  return status;
}
