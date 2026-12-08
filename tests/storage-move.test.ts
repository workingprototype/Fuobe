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
    const data = crypto.randomBytes(size + i);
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

beforeAll(async () => {
  s3 = await startS3StandIn({ pageSize: 4 });
  s3.connect();
  globalThis.__fuobeStorageLeaseMs = 250;
});
afterAll(async () => {
  move.stopStorageRunner();
  await globalThis.__fuobeStorageMove?.running;
  await s3.close();
});

beforeEach(async () => {
  globalThis.__fuobeStorageMoveStep = undefined;
  if (globalThis.__fuobeStorageMove) {
    globalThis.__fuobeStorageMove.stop = true;
    await globalThis.__fuobeStorageMove.running;
  }
  globalThis.__fuobeStorageMove = undefined;
  await s3.clearFails();
  await s3.clearRequests();
  for (const k of await s3.keys()) {
    await s3.damage(k, false);
    await s3.remove(k);
  }
  await s3place.opsSettled();
  for (const t of ["storage_ops", "storage_objects", "storage_move_files", "storage_state", "assets"]) db().prepare(`DELETE FROM ${t}`).run();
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

  it("removes an old copy only after reading both in full: one that differs is kept", async () => {
    const files = seed(5);
    await move.startMove("s3");
    await move.moveSettled();
    expect(move.storageStatus().active).toBe("s3");
    // The bytes of one file went bad in the storage after its copy was checked; what the storage says of it is unchanged.
    await s3.rot(key(files[1]));
    move.removeOldCopies();
    await move.moveSettled();
    const status = move.storageStatus();
    expect(status).toMatchObject({ active: "s3", move: { phase: "switched", paused: false } });
    expect(status.move!.stopped).toMatch(/1 old copy is kept/);
    expect(onDisk(files[1])).toBe(true);
    expect(fs.readFileSync(path.join(dir, "files", key(files[1]))).equals(want.get(files[1].id)!)).toBe(true);
    for (const a of files.filter((f) => f !== files[1])) expect(onDisk(a)).toBe(false);
    // With the storage's copy put right, asking again removes the last one.
    await s3.set(key(files[1]), want.get(files[1].id)!);
    move.removeOldCopies();
    await move.moveSettled();
    expect(move.storageStatus()).toMatchObject({ active: "s3", move: null });
    expect(onDisk(files[1])).toBe(false);
    await everyFileReads();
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
});
