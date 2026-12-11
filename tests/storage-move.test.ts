import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startS3StandIn, type StandIn } from "./helpers/s3-stand-in";
import { tempDir } from "./helpers/temp-dir";

/** Moving the stored files between the disk and S3-compatible storage (a stand-in on this computer), and back. */

const dir = tempDir("fuobe-storage-move-");
process.env.FUOBE_DATA_DIR = dir;
const { db } = await import("@/server/db");
const store = await import("@/server/file-store");
const s3place = await import("@/server/file-store-s3");
const storage = await import("@/server/storage");
const move = await import("@/server/storage-move");

type Asset = ReturnType<typeof storage.saveFile>;
const key = (a: Asset) => a.relPath.split(path.sep).join("/");
const onDisk = (a: Asset | string) => fs.existsSync(path.join(dir, "files", typeof a === "string" ? a : key(a)));

let s3: StandIn;
/** What every seeded file must read as. */
const want = new Map<string, Buffer>();

function seed(n: number, size = 3000): Asset[] {
  return Array.from({ length: n }, (_, i) => {
    // No 0xFF byte: random bytes can otherwise hold an MPEG audio frame start and read as an MP3.
    const data = crypto.randomBytes(size + i);
    for (let j = 0; j < data.length; j++) if (data[j] === 0xff) data[j] = 0;
    const a = storage.saveFile({ data, contentType: "image/png", source: i % 2 ? "upload" : "generation" });
    want.set(a.id, data);
    return a;
  });
}

async function everyFileReads(): Promise<void> {
  for (const [id, data] of want) {
    const a = storage.getAsset(id)!;
    expect(store.storedStat(a.relPath)?.size, `size of ${a.relPath}`).toBe(data.length);
    expect((await storage.readRef(id)).data.equals(data), `bytes of ${a.relPath}`).toBe(true);
  }
}

/** Calls `at[n]` just before the move carries its n-th file (from 1), and notes the files in the order they are carried. */
function onStep(at: Record<number, (carried: string[]) => void | Promise<void>>): string[] {
  const carried: string[] = [];
  globalThis.__fuobeStorageMoveStep = async (k) => {
    carried.push(k);
    await at[carried.length]?.(carried);
  };
  return carried;
}

/** As if the server was stopped by force in the middle: this process's runner is gone and still holds the move. */
function killRunner(): never {
  globalThis.__fuobeStorageMove!.stop = true;
  throw new Error("stopped by force");
}
async function startAgain(): Promise<void> {
  await globalThis.__fuobeStorageMove?.running;
  db().prepare("UPDATE storage_state SET runner = 'the-stopped-server', runner_until = ? WHERE id = 1").run(Date.now() + 250);
  globalThis.__fuobeStorageMove = undefined;
  globalThis.__fuobeStorageMoveStep = undefined;
  move.ensureStorageRunner();
}
/** The server is up again after a stop by force; nothing of the move goes on by itself yet. */
async function restarted(): Promise<void> {
  await globalThis.__fuobeStorageMove?.running;
  db().prepare("UPDATE storage_state SET runner = NULL, runner_until = NULL WHERE id = 1").run();
  globalThis.__fuobeStorageMove = undefined;
  globalThis.__fuobeStorageMoveStep = undefined;
}
/** From here to the end of the test, the move carries one file at a time (for tests that count its steps in order). */
function oneAtATime(): void {
  process.env.FUOBE_S3_MOVE_AT_ONCE = "1";
}

/** Waits until the stand-in holds `n` requests. */
async function held(n: number): Promise<void> {
  for (let i = 0; i < 600 && (await s3.holding()) !== n; i++) await new Promise((r) => setTimeout(r, 5));
  expect(await s3.holding()).toBe(n);
}

beforeAll(async () => {
  s3 = await startS3StandIn({ pageSize: 4 });
  s3.connect();
  // As some stores do: a HEAD that finds nothing closes the connection without saying so.
  await s3.closeAfterNotFound(true);
  globalThis.__fuobeStorageLeaseMs = 250;
});
afterAll(async () => {
  move.stopStorageRunner();
  await globalThis.__fuobeStorageMove?.running;
  await s3.close();
});

beforeEach(async () => {
  delete process.env.FUOBE_S3_MOVE_AT_ONCE;
  globalThis.__fuobeStorageMoveStep = undefined;
  if (globalThis.__fuobeStorageMove) {
    globalThis.__fuobeStorageMove.stop = true;
    await globalThis.__fuobeStorageMove.running;
  }
  globalThis.__fuobeStorageMove = undefined;
  await s3.clearFails();
  await s3.release();
  await s3.clearRequests();
  for (const k of await s3.keys()) {
    await s3.damage(k, false);
    await s3.remove(k);
  }
  await s3place.opsSettled();
  for (const t of ["storage_ops", "storage_objects", "storage_move_files", "storage_state", "assets", "admin_audit"]) db().prepare(`DELETE FROM ${t}`).run();
  fs.rmSync(path.join(dir, "files"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "outbox"), { recursive: true, force: true });
  want.clear();
});

describe("moving the stored files", () => {
  it("there and back: copies and checks every file, switches, and removes the old copies only when asked", async () => {
    const files = seed(11);
    // A file put in the folder by hand, with no row of its own, goes too.
    fs.mkdirSync(path.join(dir, "files", "uploads", "by-hand"), { recursive: true });
    fs.writeFileSync(path.join(dir, "files", "uploads", "by-hand", "note.txt"), "by hand");
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null, waiting: 0 });

    let status = await move.startMove("s3");
    expect(status).toMatchObject({ active: "disk", move: { from: "disk", to: "s3", phase: "copying", paused: false } });
    await move.moveSettled();
    status = move.storageStatus();
    expect(status).toMatchObject({ active: "s3", move: { phase: "switched", files: 12, filesDone: 12, filesToCheck: 0 } });
    expect(status.move!.bytesDone).toBe(status.move!.bytes);
    expect(await s3.keys()).toHaveLength(12);
    for (const a of files) expect((await s3.get(key(a)))?.equals(want.get(a.id)!)).toBe(true);
    expect((await s3.get("uploads/by-hand/note.txt"))?.toString()).toBe("by hand");
    await everyFileReads();
    // Nobody asked: the old copies are all still there.
    expect(files.every((a) => onDisk(a))).toBe(true);
    // A new file goes to the new place only.
    const [fresh] = seed(1);
    expect(await s3place.opsSettled()).toBe(true);
    expect(onDisk(fresh)).toBe(false);
    expect((await s3.get(key(fresh)))?.equals(want.get(fresh.id)!)).toBe(true);

    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect(files.some((a) => onDisk(a))).toBe(false);
    expect(onDisk("uploads/by-hand/note.txt")).toBe(false);
    await everyFileReads();

    // And back the other way, the same way.
    await move.startMove("disk");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: { from: "s3", to: "disk", phase: "switched", files: 13, filesDone: 13 } });
    for (const a of [...files, fresh]) expect(fs.readFileSync(store.absolutePath(a.relPath)).equals(want.get(a.id)!)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "files", "uploads", "by-hand", "note.txt"), "utf8")).toBe("by hand");
    expect(await s3.keys()).toHaveLength(13);
    const [later] = seed(1);
    expect(onDisk(later)).toBe(true);
    expect(s3place.opsWaiting()).toBe(0);
    expect(await s3.get(key(later))).toBeNull();
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null, waiting: 0 });
    expect(await s3.keys()).toEqual([]);
    await everyFileReads();
    expect(fs.readdirSync(path.join(dir, "files", "outputs")).length).toBeGreaterThan(0);
  });

  it("goes on after a restart half-way, and every file stays readable meanwhile", async () => {
    oneAtATime();
    seed(10);
    onStep({ 5: killRunner });
    await move.startMove("s3");
    await move.moveSettled();
    const half = move.storageStatus();
    expect(half).toMatchObject({ active: "disk", move: { phase: "copying", paused: false, files: 10, filesDone: 4 } });
    expect(await s3.keys()).toHaveLength(4);
    await everyFileReads();
    // The server that starts next waits for the stopped one's hold on the move to end, then carries on from the list.
    await startAgain();
    expect(move.storageStatus().move?.filesDone).toBe(4);
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 10, filesDone: 10 } });
    expect(await s3.keys()).toHaveLength(10);
    // The four copied before the restart were not sent a second time.
    expect((await s3.requests()).filter((r) => r.method === "PUT" && !r.key?.startsWith(".fuobe-check-") && r.status === 200)).toHaveLength(10);
    await everyFileReads();
  });

  it("carries a file that changed during the move, through the app or past it", async () => {
    oneAtATime();
    const files = seed(6);
    const byKey = new Map(files.map((a) => [key(a), a]));
    const changed = crypto.randomBytes(5000);
    const carried = onStep({
      4: (keys) => {
        // The first file copied is rewritten by the app; the second is written over on the disk directly.
        const first = byKey.get(keys[0])!;
        storage.rewriteAsset(first.id, changed);
        want.set(first.id, changed);
        const second = byKey.get(keys[1])!;
        const grown = Buffer.concat([want.get(second.id)!, Buffer.from("more")]);
        fs.writeFileSync(store.absolutePath(second.relPath), grown);
        db().prepare("UPDATE assets SET size = ? WHERE id = ?").run(grown.length, second.id);
        want.set(second.id, grown);
      },
    });
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 6, filesDone: 6 } });
    expect((await s3.get(carried[0]))?.equals(changed)).toBe(true);
    expect((await s3.get(carried[1]))?.equals(want.get(byKey.get(carried[1])!.id)!)).toBe(true);
    // Both were copied twice.
    expect(carried.filter((k) => k === carried[0]).length).toBe(2);
    expect(carried.filter((k) => k === carried[1]).length).toBe(2);
    await everyFileReads();
  });

  it("a file deleted during the move is gone from both places, copied already or not", async () => {
    const files = seed(6);
    const byKey = new Map(files.map((a) => [key(a), a]));
    const gone: string[] = [];
    onStep({
      4: (keys) => {
        const copied = byKey.get(keys[0])!;
        const waiting = files.find((a) => !keys.includes(key(a)))!;
        for (const a of [copied, waiting]) {
          storage.deleteAsset(a.id);
          want.delete(a.id);
          gone.push(key(a));
          expect(onDisk(a)).toBe(false);
        }
      },
    });
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 4, filesDone: 4 } });
    expect(await s3.keys()).toHaveLength(4);
    for (const k of gone) expect(await s3.get(k)).toBeNull();
    await everyFileReads();
    // After the switch, with the old copies still there: a delete removes the file and its old copy at once.
    const last = files.find((a) => want.has(a.id))!;
    expect(onDisk(last)).toBe(true);
    storage.deleteAsset(last.id);
    want.delete(last.id);
    expect(onDisk(last)).toBe(false);
    expect(store.storedStat(last.relPath)).toBeNull();
    expect(await s3place.opsSettled()).toBe(true);
    expect(await s3.get(key(last))).toBeNull();
    // And a file rewritten after the switch loses its old copy, so no old bytes are left behind.
    const kept = files.find((a) => want.has(a.id))!;
    storage.rewriteAsset(kept.id, Buffer.from("new bytes"));
    want.set(kept.id, Buffer.from("new bytes"));
    expect(onDisk(kept)).toBe(false);
    await everyFileReads();
  });

  it("a failed check stops the switch", async () => {
    const files = seed(5);
    await s3.damage(key(files[2]));
    await move.startMove("s3");
    await move.moveSettled();
    const status = move.storageStatus();
    expect(status).toMatchObject({ active: "disk", move: { phase: "copying", paused: true, files: 5, filesDone: 4, filesToCheck: 1 } });
    expect(status.move!.stopped).toMatch(/1 file couldn't be copied and checked, so nothing was switched/);
    // Nothing changed for anyone: files are read from and written to the disk.
    await everyFileReads();
    const [fresh] = seed(1);
    expect(onDisk(fresh)).toBe(true);
    // Tried three times before it gave up on that file.
    expect((await s3.requests()).filter((r) => r.method === "PUT" && r.key === key(files[2]))).toHaveLength(3);
    // Once the storage holds files as they are sent, Resume copies it again and the move finishes.
    await s3.damage(key(files[2]), false);
    expect(move.resumeMove()).toMatchObject({ move: { paused: false, filesToCheck: 0 } });
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 6, filesDone: 6 } });
    expect((await s3.get(key(files[2])))?.equals(want.get(files[2].id)!)).toBe(true);
    await everyFileReads();
  });

  it("pauses, shows how far it is, and resumes", async () => {
    seed(8);
    onStep({ 4: () => void move.pauseMove() });
    await move.startMove("s3");
    await move.moveSettled();
    const paused = move.storageStatus();
    expect(paused).toMatchObject({ active: "disk", move: { phase: "copying", paused: true, files: 8 } });
    expect(paused.move!.filesDone).toBeGreaterThanOrEqual(3);
    expect(paused.move!.filesDone).toBeLessThan(8);
    expect(paused.move!.bytesDone).toBeLessThan(paused.move!.bytes);
    const before = (await s3.keys()).length;
    await new Promise((r) => setTimeout(r, 100));
    expect((await s3.keys()).length).toBe(before);
    await everyFileReads();
    // Starting the same move again is the same as Resume.
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", filesDone: 8 } });
  });

  it("stops by itself while the storage can't be reached, switches nothing, and goes on with Resume", async () => {
    seed(4);
    onStep({ 2: () => s3.fail({ method: "PUT", status: 503, times: 1_000_000 }) });
    await move.startMove("s3");
    await move.moveSettled();
    const status = move.storageStatus();
    expect(status).toMatchObject({ active: "disk", move: { phase: "copying", paused: true, filesToCheck: 0 } });
    expect(status.move!.stopped).toMatch(/couldn't be reached/);
    await everyFileReads();
    await s3.clearFails();
    globalThis.__fuobeStorageMoveStep = undefined;
    move.resumeMove();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", filesDone: 4 } });
  });

  it("removes an old copy only when the copy in use is proven the same by size and sha-256, reading nothing in full the storage vouches for", async () => {
    const files = seed(6);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus().active).toBe("s3");
    // One file's copy in the storage is other bytes now (written there by another tool); the storage says so.
    await s3.set(key(files[1]), Buffer.from("other bytes"));
    // Two were put there again by another tool with no sha-256 of their own: those are read in full. One is the same
    // bytes; the other's bytes went bad.
    await s3.set(key(files[2]), want.get(files[2].id)!, true);
    await s3.set(key(files[3]), want.get(files[3].id)!, true);
    await s3.rot(key(files[3]));
    await s3.clearRequests();
    move.removeOldCopies();
    await move.moveSettled();
    const status = move.storageStatus();
    expect(status).toMatchObject({ active: "s3", move: { phase: "switched", paused: false } });
    expect(status.move!.stopped).toBe("2 old copies are kept: they differ from the files in use.");
    for (const a of [files[1], files[3]]) expect(fs.readFileSync(path.join(dir, "files", key(a))).equals(want.get(a.id)!)).toBe(true);
    for (const a of [files[0], files[2], files[4], files[5]]) expect(onDisk(a)).toBe(false);
    // The storage was asked for each copy's facts; only the two with no sha-256 of their own were read.
    const asked = await s3.requests();
    expect(asked.filter((r) => r.method === "HEAD")).toHaveLength(6);
    expect(asked.filter((r) => r.method === "GET").map((r) => r.key).sort()).toEqual([key(files[2]), key(files[3])].sort());
    expect(asked.filter((r) => r.method !== "HEAD" && r.method !== "GET")).toEqual([]);
    // With the storage's copies put right, asking again removes the last ones.
    for (const a of [files[1], files[3]]) await s3.set(key(a), want.get(a.id)!);
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect(files.some((a) => onDisk(a))).toBe(false);
    await everyFileReads();
  });

  it.each(["keep", "none", "wrong"] as const)("trusts only the sha-256 the storage worked out itself, never Fuobe's own note alone, before removing an old copy (storage checksums: %s)", async (mode) => {
    const files = seed(3);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus().active).toBe("s3");
    // Every PUT carried the checksum, and the storage checked the bytes against it.
    expect((await s3.requests()).filter((r) => r.method === "PUT" && r.key && !r.key.startsWith(".fuobe-check-"))).toHaveLength(3);
    await s3.checksums(mode);
    // A copy that went bad at rest: what Fuobe noted with it (x-amz-meta-sha256) still says the old bytes.
    if (mode === "none") await s3.rot(key(files[0]));
    await s3.clearRequests();
    try {
      move.removeOldCopies();
      await move.moveSettled();
      const asked = await s3.requests();
      const gets = asked.filter((r) => r.method === "GET").map((r) => r.key);
      if (mode === "keep") {
        // The storage's own checksum matches: nothing is read in full, and every old copy goes.
        expect(gets).toEqual([]);
        expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
        expect(files.some((a) => onDisk(a))).toBe(false);
      } else if (mode === "none") {
        // No checksum from the storage: each copy is read in full, and the one gone bad keeps its old copy.
        expect(gets.sort()).toEqual(files.map((a) => key(a)).sort());
        expect(move.storageStatus().move!.stopped).toBe("1 old copy is kept: it differs from the file in use.");
        expect(onDisk(files[0])).toBe(true);
        expect(fs.readFileSync(path.join(dir, "files", key(files[0]))).equals(want.get(files[0].id)!)).toBe(true);
        for (const a of files.slice(1)) expect(onDisk(a)).toBe(false);
      } else {
        // A checksum that doesn't match: every old copy is kept.
        expect(move.storageStatus().move!.stopped).toBe("3 old copies are kept: they differ from the files in use.");
        for (const a of files) expect(onDisk(a)).toBe(true);
      }
    } finally {
      await s3.checksums("keep");
    }
  });

  it.each([undefined, "2"])("copies a few files at once, as many as FUOBE_S3_MOVE_AT_ONCE says (%s; 4 when not set), each sent with no question first and kept with its type", async (atOnce) => {
    if (atOnce) process.env.FUOBE_S3_MOVE_AT_ONCE = atOnce;
    const n = Number(atOnce ?? 4);
    const files = seed(10);
    let ready: Promise<void> | null = null;
    // Every copy waits in the storage until it is let go (the hold is in place before the first is sent).
    globalThis.__fuobeStorageMoveStep = async () => void (await (ready ??= s3.hold({ method: "PUT", times: 1000 })));
    await move.startMove("s3");
    await held(n);
    await new Promise((r) => setTimeout(r, 150));
    expect(await s3.holding()).toBe(n);
    await s3.release();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 10, filesDone: 10 } });
    // Each file: sent, then checked; never asked about before (nothing here knew of a copy there).
    const asked = (await s3.requests()).filter((r) => r.key && !r.key.startsWith(".fuobe-check-"));
    for (const a of files) expect(asked.filter((r) => r.key === key(a)).map((r) => r.method), key(a)).toEqual(["PUT", "HEAD"]);
    for (const a of files) expect(await s3.type(key(a))).toBe("image/png");
    await everyFileReads();
  });

  it("notes each file's header facts as it copies it to the storage, so the checks after the switch ask the storage nothing", async () => {
    const { encodePng } = await import("@/server/png");
    const files = seed(2);
    const data = encodePng({ width: 5, height: 4, data: Buffer.alloc(80, 33) });
    const picture = storage.saveFile({ data, contentType: "image/png", source: "upload" });
    want.set(picture.id, data);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus().active).toBe("s3");
    globalThis.__fuobeStoredHeads?.clear();
    globalThis.__fuobeStoredFacts?.clear();
    await s3.clearRequests();
    expect(storage.pictureSize(picture.url)).toEqual({ width: 5, height: 4 });
    for (const a of [...files, picture]) {
      expect(store.knownFacts(key(a), store.storedStat(key(a))!), key(a)).not.toBeNull();
      expect(storage.localHead(a.url, 64)?.equals(want.get(a.id)!.subarray(0, 64)), key(a)).toBe(true);
      expect(storage.storedMedia(a.url), key(a)).toEqual({ info: null });
    }
    expect(await s3.requests()).toEqual([]);
  });

  it("moving an install with no files switches and is done: there are no old copies to remove", async () => {
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    await move.startMove("disk");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    const switches = db().prepare("SELECT detail_json FROM admin_audit WHERE action = 'storage.move_switch' ORDER BY id").all() as { detail_json: string }[];
    expect(switches.map((r) => JSON.parse(r.detail_json))).toEqual([
      { from: "disk", to: "s3", files: 0 },
      { from: "s3", to: "disk", files: 0 },
    ]);
  });

  it("Resume never writes an old copy over the file in use, nor removes the file in use", async () => {
    const files = seed(3);
    await move.startMove("s3");
    await move.moveSettled();
    // One old copy on the disk is no longer what the file in use is.
    fs.writeFileSync(path.join(dir, "files", key(files[0])), "an old copy that differs");
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus().move).toMatchObject({ phase: "switched" });
    expect(move.storageStatus().move!.stopped).toMatch(/1 old copy is kept/);
    for (let i = 0; i < 2; i++) {
      move.resumeMove();
      await move.moveSettled();
      expect((await s3.get(key(files[0])))?.equals(want.get(files[0].id)!)).toBe(true);
      expect(fs.readFileSync(path.join(dir, "files", key(files[0])), "utf8")).toBe("an old copy that differs");
      // A file listed to carry whose old copy is gone leaves the file in use alone too.
      fs.rmSync(path.join(dir, "files", key(files[1])), { force: true });
      db().prepare("INSERT INTO storage_move_files (rel, state, seq, size) VALUES (?, 'pending', 0, 1) ON CONFLICT(rel) DO UPDATE SET state = 'pending'").run(key(files[1]));
    }
    expect((await s3.get(key(files[1])))?.equals(want.get(files[1].id)!)).toBe(true);
    await everyFileReads();
  });

  it("asked to go back while it copies: a copy of a file that changed since is removed with the rest", async () => {
    const files = seed(6);
    onStep({ 4: () => void move.pauseMove() });
    await move.startMove("s3");
    await move.moveSettled();
    globalThis.__fuobeStorageMoveStep = undefined;
    // A file copied already gets new bytes, and another copied already is deleted, while the move is held.
    const copied = files.filter((a) => (move.storageStatus(), db().prepare("SELECT 1 FROM storage_move_files WHERE rel = ? AND state = 'done'").get(key(a))));
    expect(copied.length).toBeGreaterThanOrEqual(2);
    const fresh = crypto.randomBytes(4000);
    store.replaceStored(copied[0].relPath, fresh);
    want.set(copied[0].id, fresh);
    storage.deleteAsset(copied[1].id);
    want.delete(copied[1].id);
    expect(await move.startMove("disk")).toMatchObject({ active: "disk", move: { from: "s3", to: "disk", phase: "switched", files: 0 } });
    await move.moveSettled();
    await everyFileReads();
    expect(store.storedExists(copied[1].relPath)).toBe(false);
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    expect(await s3.keys()).toEqual([]);
    await everyFileReads();
    expect(store.storedExists(copied[1].relPath)).toBe(false);
  });

  it("a key in the bucket that names a folder is no file: the move back goes on past it", async () => {
    seed(2);
    await move.startMove("s3");
    await move.moveSettled();
    move.removeOldCopies();
    await move.moveSettled();
    await s3.set("outputs/", Buffer.alloc(0));
    await move.startMove("disk");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: { phase: "switched", files: 2, filesDone: 2 } });
    await everyFileReads();
    await s3.remove("outputs/");
  });

  it("a file written during the move goes too, and a file that reached the old place as reads switched is carried over", async () => {
    seed(4);
    let during: Asset | undefined;
    onStep({ 2: () => void ([during] = seed(1)) });
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 5, filesDone: 5 } });
    expect((await s3.get(key(during!)))?.equals(want.get(during!.id)!)).toBe(true);
    // A write that began before the switch and landed on the disk after it, as its writer notes it.
    const late = "outputs/2026-01-02/late.txt";
    fs.mkdirSync(path.dirname(store.absolutePath(late)), { recursive: true });
    fs.writeFileSync(store.absolutePath(late), "landed late");
    db().prepare("INSERT INTO storage_move_files (rel, state, seq) VALUES (?, 'pending', 1)").run(late);
    // Readable at once, from where it is.
    expect((await store.readStored(late)).toString()).toBe("landed late");
    move.ensureStorageRunner();
    await move.moveSettled();
    expect((await s3.get(late))?.toString()).toBe("landed late");
    expect(move.storageStatus().move).toMatchObject({ phase: "switched", files: 6, filesDone: 6 });
    await everyFileReads();
  });

  it("asked to go back while it copies: the files stay where they are, and what was copied is removed when asked", async () => {
    const files = seed(6);
    onStep({ 4: () => void move.pauseMove() });
    await move.startMove("s3");
    await move.moveSettled();
    expect((await s3.keys()).length).toBeGreaterThanOrEqual(3);
    globalThis.__fuobeStorageMoveStep = undefined;
    expect(await move.startMove("disk")).toMatchObject({ active: "disk", move: { from: "s3", to: "disk", phase: "switched", files: 0 } });
    await move.moveSettled();
    await everyFileReads();
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    expect(await s3.keys()).toEqual([]);
    expect(files.every((a) => onDisk(a))).toBe(true);
    await everyFileReads();
  });

  it("starts only on storage that takes a test file, and says what to do in the owner's words", async () => {
    seed(2);
    await expect(move.startMove("disk")).rejects.toThrow("Your files are on this disk already.");
    expect(() => move.pauseMove()).toThrow("No move is under way.");
    expect(() => move.removeOldCopies()).toThrow("No move is under way.");
    const secret = process.env.FUOBE_S3_SECRET!;
    try {
      delete process.env.FUOBE_S3_SECRET;
      await expect(move.startMove("s3")).rejects.toThrow(s3place.NOT_CONNECTED);
      process.env.FUOBE_S3_SECRET = "not-the-secret";
      const refused = (await move.startMove("s3").then(() => null, (e: Error) => e))!;
      expect(refused).toBeInstanceOf(move.MoveError);
      expect(refused.message).toMatch(/isn't ready for the move yet: .*403 \(SignatureDoesNotMatch\)/);
      expect(refused.message).not.toContain("not-the-secret");
    } finally {
      process.env.FUOBE_S3_SECRET = secret;
    }
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    expect((await s3.keys()).filter((k) => !k.startsWith(".fuobe-check-"))).toEqual([]);
    const status = JSON.stringify(move.storageStatus());
    expect(status).not.toContain(secret);
    expect(move.storageStatus().s3).toMatchObject({ ready: true, secretSet: true });
    // The old copies can't be removed before the switch.
    onStep({ 1: () => void move.pauseMove() });
    await move.startMove("s3");
    await move.moveSettled();
    expect(() => move.removeOldCopies()).toThrow(/once the move has switched over/);
  });
  it("a copy that reached the storage just before a restart is deleted with its file, and removing the old copies doesn't bring it back", async () => {
    const files = seed(4);
    let k = "";
    onStep({
      2: async (keys) => {
        // The second file's copy reaches the storage, and the server stops by force before it has noted that.
        k = keys[1];
        await s3.set(k, fs.readFileSync(path.join(dir, "files", k)));
        killRunner();
      },
    });
    await move.startMove("s3");
    await move.moveSettled();
    expect(db().prepare("SELECT 1 FROM storage_objects WHERE rel = ?").get(k)).toBeUndefined();
    expect(await s3.get(k)).not.toBeNull();
    await restarted();
    // The owner goes back to the disk, and the file's owner deletes it.
    expect(await move.startMove("disk")).toMatchObject({ active: "disk", move: { from: "s3", to: "disk", phase: "switched" } });
    const gone = files.find((a) => key(a) === k)!;
    storage.deleteAsset(gone.id);
    want.delete(gone.id);
    expect(await s3place.opsSettled()).toBe(true);
    expect(await s3.get(k)).toBeNull();
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    expect(onDisk(k)).toBe(false);
    expect(await s3.keys()).toEqual([]);
    await everyFileReads();
  });

  it("an old copy with no file in use is never made a file in use: it stays where it is and is counted", async () => {
    const files = seed(3);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched" } });
    // A file only the old place has, that nothing here noted.
    const only = "outputs/2026-01-02/only-here.txt";
    fs.mkdirSync(path.dirname(store.absolutePath(only)), { recursive: true });
    fs.writeFileSync(store.absolutePath(only), "only in the old place");
    move.removeOldCopies();
    await move.moveSettled();
    let status = move.storageStatus();
    expect(status).toMatchObject({ active: "s3", move: { phase: "switched", paused: false } });
    expect(status.move!.stopped).toBe("1 old copy is kept: it has no file in use.");
    expect(fs.readFileSync(store.absolutePath(only), "utf8")).toBe("only in the old place");
    expect(await s3.get(only)).toBeNull();
    expect(store.storedExists(only)).toBe(true);
    expect(files.some((a) => onDisk(a))).toBe(false);
    expect(await s3.keys()).toHaveLength(3);
    // Asked again, with an old copy that differs beside it: both are kept, and the sentence says why.
    fs.mkdirSync(path.dirname(path.join(dir, "files", key(files[0]))), { recursive: true });
    fs.writeFileSync(path.join(dir, "files", key(files[0])), "an old copy that differs");
    move.removeOldCopies();
    await move.moveSettled();
    status = move.storageStatus();
    expect(status.move!.stopped).toBe("2 old copies are kept: they differ from the files in use, or have no file in use.");
    expect(await s3.get(only)).toBeNull();
    expect((await s3.get(key(files[0])))?.equals(want.get(files[0].id)!)).toBe(true);
    // Taken away by hand, the rest goes.
    fs.rmSync(store.absolutePath(only));
    fs.rmSync(path.join(dir, "files", key(files[0])));
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    await everyFileReads();
  });

  it.each(["rewritten", "deleted", "left with an old copy that differs"] as const)(
    "a server held up past its hold on the move, while another took it over and switched, writes and removes nothing (the file was %s)",
    async (what) => {
      const files = seed(4);
      const fresh = crypto.randomBytes(2500);
      let k = "";
      onStep({
        2: async (keys) => {
          k = keys[1];
          // Held up here, past its hold. Another server takes the move over, copies every file, and switches.
          db().prepare("UPDATE storage_state SET runner = 'another-server', runner_until = ? WHERE id = 1").run(Date.now() + 600_000);
          for (const a of files) {
            const sent = await s3place.s3Upload(key(a), store.absolutePath(a.relPath));
            s3place.recordObject(key(a), sent.size, sent.sha256);
            db().prepare("UPDATE storage_move_files SET state = 'done', size = ?, sha256 = ? WHERE rel = ?").run(sent.size, sent.sha256, key(a));
          }
          const s = store.storageState();
          store.saveStorageState({ active: "s3", move: { ...s.move!, phase: "switched", switchedAt: Date.now() } });
          // Then the file this server was about to carry changes through the app.
          const a = files.find((f) => key(f) === k)!;
          if (what === "deleted") {
            storage.deleteAsset(a.id);
            want.delete(a.id);
          } else {
            const old = fs.readFileSync(store.absolutePath(a.relPath));
            storage.rewriteAsset(a.id, fresh);
            want.set(a.id, fresh);
            expect(onDisk(a)).toBe(false);
            if (what !== "rewritten") fs.writeFileSync(store.absolutePath(a.relPath), old);
          }
          expect(await s3place.opsSettled()).toBe(true);
          await s3.clearRequests();
        },
      });
      await move.startMove("s3");
      await globalThis.__fuobeStorageMove!.running;
      await new Promise((r) => setTimeout(r, 400));
      await globalThis.__fuobeStorageMove!.running;
      // It woke, saw the move in other hands, and stopped.
      expect((await s3.requests()).filter((r) => r.method === "PUT" || r.method === "DELETE")).toEqual([]);
      expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", paused: false } });
      expect(db().prepare("SELECT runner FROM storage_state WHERE id = 1").get()).toEqual({ runner: "another-server" });
      const a = files.find((f) => key(f) === k)!;
      if (what === "deleted") expect(await s3.get(k)).toBeNull();
      else expect((await s3.get(k))?.equals(fresh)).toBe(true);
      if (what === "left with an old copy that differs") expect(onDisk(a)).toBe(true);
      expect(await s3.keys()).toHaveLength(what === "deleted" ? 3 : 4);
      await everyFileReads();
    },
  );

  it("only the stored files' own folders are the move's: anything else in the bucket or the files folder is left where it is", async () => {
    seed(3);
    // On the disk, beside the stored files' folders.
    fs.mkdirSync(path.join(dir, "files", "elsewhere"), { recursive: true });
    fs.writeFileSync(path.join(dir, "files", "elsewhere", "kept.txt"), "not a stored file");
    await move.startMove("s3");
    await move.moveSettled();
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect(onDisk("elsewhere/kept.txt")).toBe(true);
    expect(await s3.keys()).toHaveLength(3);
    // In the bucket, things that are not stored files.
    const strays = ["backups/site.tar", "notes.txt", "outputs-old/x.png", "outputs/../escape.txt", "uploads/./dot.txt"];
    for (const k of strays) await s3.set(k, Buffer.from("not a stored file"));
    await move.startMove("disk");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: { phase: "switched", files: 3, filesDone: 3 } });
    expect([...store.diskList()].map((f) => f.key).filter((k) => !k.startsWith("outputs/") && !k.startsWith("uploads/"))).toEqual(["elsewhere/kept.txt"]);
    expect(onDisk("backups/site.tar")).toBe(false);
    expect(onDisk("escape.txt")).toBe(false);
    expect(onDisk("uploads/dot.txt")).toBe(false);
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    expect(await s3.keys()).toEqual([...strays].sort());
    await everyFileReads();
  });

  it.each([false, true])("a file deleted while its copy is on its way to the storage is in neither place after (the move cancelled meanwhile: %s)", async (cancelled) => {
    const files = seed(4);
    let k = "";
    onStep({ 2: (keys) => s3.hold({ method: "PUT", key: (k = keys[1]) }) });
    await move.startMove("s3");
    await held(1);
    const gone = files.find((a) => key(a) === k)!;
    if (cancelled) expect(await move.startMove("disk")).toMatchObject({ active: "disk", move: { from: "s3", to: "disk", phase: "switched" } });
    storage.deleteAsset(gone.id);
    want.delete(gone.id);
    // The delete has reached the storage before the copy does.
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.requests()).filter((r) => r.key === k).map((r) => r.method)).toContain("DELETE");
    await s3.release();
    await move.moveSettled();
    expect(await s3place.opsSettled()).toBe(true);
    // The copy did land, after the delete; it went all the same.
    expect((await s3.requests()).filter((r) => r.key === k && r.method === "PUT" && r.status === 200)).toHaveLength(1);
    expect(await s3.get(k)).toBeNull();
    expect(onDisk(k)).toBe(false);
    expect(store.storedExists(gone.relPath)).toBe(false);
    if (!cancelled) {
      expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", files: 3, filesDone: 3 } });
      expect(await s3.keys()).toHaveLength(3);
    } else {
      expect(move.storageStatus()).toMatchObject({ active: "disk", move: { phase: "switched" } });
      move.removeOldCopies();
      await move.moveSettled();
      expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
      expect(await s3.keys()).toEqual([]);
    }
    await everyFileReads();
  });

  it.each([false, true])("a file deleted while its copy is on its way to the disk is in neither place after (the move cancelled meanwhile: %s)", async (cancelled) => {
    const files = seed(4);
    await move.startMove("s3");
    await move.moveSettled();
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    let k = "";
    // The storage has given the file's bytes; they are on their way here.
    onStep({ 2: (keys) => s3.hold({ method: "GET", key: (k = keys[1]), answer: true }) });
    await move.startMove("disk");
    await held(1);
    const gone = files.find((a) => key(a) === k)!;
    if (cancelled) expect(await move.startMove("s3")).toMatchObject({ active: "s3", move: { from: "disk", to: "s3", phase: "switched" } });
    storage.deleteAsset(gone.id);
    want.delete(gone.id);
    expect(await s3place.opsSettled()).toBe(true);
    await s3.release();
    await move.moveSettled();
    expect(await s3place.opsSettled()).toBe(true);
    expect(onDisk(k)).toBe(false);
    expect(await s3.get(k)).toBeNull();
    expect(store.storedExists(gone.relPath)).toBe(false);
    if (!cancelled) {
      expect(move.storageStatus()).toMatchObject({ active: "disk", move: { phase: "switched", files: 3, filesDone: 3 } });
    } else {
      expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched" } });
      move.removeOldCopies();
      await move.moveSettled();
      expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
      expect([...store.diskList()]).toEqual([]);
    }
    await everyFileReads();
  });

  it("goes on after a restart while the old copies are being removed", async () => {
    oneAtATime();
    const files = seed(6);
    await move.startMove("s3");
    await move.moveSettled();
    onStep({ 3: killRunner });
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "removing", paused: false } });
    expect(files.filter((a) => onDisk(a))).toHaveLength(4);
    await everyFileReads();
    await startAgain();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect(files.some((a) => onDisk(a))).toBe(false);
    expect(await s3.keys()).toHaveLength(6);
    await everyFileReads();
  });

  it("a restart right after the switch: the new place stays in use, and what was left to do is done", async () => {
    const files = seed(5);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched" } });
    // The server stops by force here, still holding the move. A write that began before the switch has landed on the
    // disk, as its writer noted.
    const late = "uploads/2026-01-02/late.txt";
    fs.mkdirSync(path.dirname(store.absolutePath(late)), { recursive: true });
    fs.writeFileSync(store.absolutePath(late), "landed late");
    db().prepare("INSERT INTO storage_move_files (rel, state, seq) VALUES (?, 'pending', 1)").run(late);
    await startAgain();
    // At once, before the stopped server's hold has ended: every file reads, a new one goes to the new place only, and
    // a delete reaches both places.
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: { phase: "switched", paused: false } });
    await everyFileReads();
    expect((await store.readStored(late)).toString()).toBe("landed late");
    const [fresh] = seed(1);
    expect(onDisk(fresh)).toBe(false);
    storage.deleteAsset(files[0].id);
    want.delete(files[0].id);
    expect(onDisk(files[0])).toBe(false);
    await move.moveSettled();
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.get(late))?.toString()).toBe("landed late");
    expect(await s3.get(key(files[0]))).toBeNull();
    expect((await s3.get(key(fresh)))?.equals(want.get(fresh.id)!)).toBe(true);
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect([...store.diskList()]).toEqual([]);
    expect((await store.readStored(late)).toString()).toBe("landed late");
    await everyFileReads();
  });

  it("the admin log has a row when a move starts, switches, is cancelled and when the old copies are removed, with no file's name", async () => {
    const files = seed(3);
    const rows = () =>
      (db().prepare("SELECT actor, action, target, detail_json, status FROM admin_audit WHERE action LIKE 'storage.%' ORDER BY id").all() as { actor: string; action: string; target: string | null; detail_json: string; status: number }[]).map((r) => ({
        actor: r.actor,
        action: r.action,
        target: r.target,
        detail: JSON.parse(r.detail_json) as unknown,
        status: r.status,
      }));
    await move.startMove("s3");
    await move.moveSettled();
    expect(rows()).toEqual([
      { actor: "owner", action: "storage.move_start", target: null, detail: { from: "disk", to: "s3" }, status: 200 },
      { actor: "system", action: "storage.move_switch", target: null, detail: { from: "disk", to: "s3", files: 3 }, status: 200 },
    ]);
    // Pause and Resume are no rows of their own.
    move.pauseMove();
    move.resumeMove();
    await move.moveSettled();
    // An old copy that differs is kept, and the row says how many were.
    fs.writeFileSync(path.join(dir, "files", key(files[0])), "an old copy that differs");
    move.removeOldCopies();
    await move.moveSettled();
    fs.rmSync(path.join(dir, "files", key(files[0])));
    move.removeOldCopies();
    await move.moveSettled();
    expect(rows().slice(2)).toEqual([
      { actor: "system", action: "storage.old_copies_removed", target: null, detail: { place: "disk", kept: 1 }, status: 200 },
      { actor: "system", action: "storage.old_copies_removed", target: null, detail: { place: "disk", kept: 0 }, status: 200 },
    ]);
    onStep({ 2: () => void move.pauseMove() });
    await move.startMove("disk");
    await move.moveSettled();
    await move.startMove("s3");
    expect(rows().slice(4)).toEqual([
      { actor: "owner", action: "storage.move_start", target: null, detail: { from: "s3", to: "disk" }, status: 200 },
      { actor: "owner", action: "storage.move_cancel", target: null, detail: { from: "s3", to: "disk" }, status: 200 },
    ]);
    const all = JSON.stringify(rows());
    for (const a of files) {
      expect(all).not.toContain(a.id);
      expect(all).not.toContain(path.basename(a.relPath));
    }
    expect(all).not.toContain(s3.secret);
  });
});
