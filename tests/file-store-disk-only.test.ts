import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers/temp-dir";

/**
 * An install that keeps its files on this disk (the default, with no storage connected): ordinary use writes nothing
 * about where files are kept, and makes no outbox.
 */

const dir = tempDir("fuobe-file-store-disk-");
process.env.FUOBE_DATA_DIR = dir;
for (const k of ["FUOBE_S3_ENDPOINT", "FUOBE_S3_BUCKET", "FUOBE_S3_KEY_ID", "FUOBE_S3_SECRET", "FUOBE_S3_REGION"]) delete process.env[k];
const { db } = await import("@/server/db");
const store = await import("@/server/file-store");
const storage = await import("@/server/storage");
const { storedFileResponse } = await import("@/server/file-response");
const { removeOutputs } = await import("@/server/takedown");
const move = await import("@/server/storage-move");

const TABLES = ["storage_state", "storage_objects", "storage_ops", "storage_move_files"];
const rows = () => Object.fromEntries(TABLES.map((t) => [t, Number((db().prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n)]));
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());

describe("an install that keeps its files on this disk", () => {
  it("saves, reads, rewrites, serves and deletes files with nothing written about where they are kept, and no outbox", async () => {
    // What the server does at start.
    move.ensureStorageRunner();
    const data = crypto.randomBytes(50_000);
    const a = storage.saveFile({ data, contentType: "image/png", source: "generation" });
    // A file moved in from the scratch folder.
    const from = path.join(store.scratchDir(), "moved-in.bin");
    const big = crypto.randomBytes(120_000);
    fs.writeFileSync(from, big);
    const b = storage.adoptFile({ from, contentType: "video/mp4", name: "clip.mp4", source: "upload" });
    expect(fs.existsSync(from)).toBe(false);
    for (const [x, want] of [
      [a, data],
      [b, big],
    ] as const) {
      // Where it always was: under the files folder, by its own path.
      expect(fs.readFileSync(path.join(dir, "files", x.relPath)).equals(want)).toBe(true);
      expect(store.storedStat(x.relPath)?.size).toBe(want.length);
      expect((await storage.readRef(x.id)).data.equals(want)).toBe(true);
      expect(store.readOnDiskSync(x.relPath)?.equals(want)).toBe(true);
      expect(storage.localHead(x.url, 16)?.equals(want.subarray(0, 16))).toBe(true);
      const whole = await storedFileResponse(new Request(`http://localhost:3000${x.url}`), x.relPath);
      expect(whole.status).toBe(200);
      expect((await bytes(whole)).equals(want)).toBe(true);
      const part = await storedFileResponse(new Request(`http://localhost:3000${x.url}`, { headers: { range: "bytes=10-19" } }), x.relPath);
      expect(part.status).toBe(206);
      expect((await bytes(part)).equals(want.subarray(10, 20))).toBe(true);
    }
    storage.storedMedia(b.url);
    await storage.warmInputs({ images: [a.url], video: b.id });
    expect(await store.warmStored(a.relPath)).toBeNull();
    expect(store.allOnDisk()).toBe(true);
    const next = crypto.randomBytes(30_000);
    expect(storage.rewriteAsset(a.id, next)?.size).toBe(next.length);
    expect(fs.readFileSync(path.join(dir, "files", a.relPath)).equals(next)).toBe(true);
    expect((await storedFileResponse(new Request("http://localhost:3000/x"), "outputs/2026-01-02/none.png")).status).toBe(404);
    storage.deleteAsset(a.id);
    expect(fs.existsSync(path.join(dir, "files", a.relPath))).toBe(false);
    // Taken down with a copy kept: moved on this disk.
    expect(await removeOutputs({ assetIds: [b.id] }, true)).toBe(1);
    expect(fs.existsSync(path.join(dir, "files", b.relPath))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "evidence", `${b.id}.mp4`)).equals(big)).toBe(true);

    expect(rows()).toEqual({ storage_state: 0, storage_objects: 0, storage_ops: 0, storage_move_files: 0 });
    expect(fs.existsSync(path.join(dir, "outbox"))).toBe(false);
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null, waiting: 0, s3: { ready: false } });
    expect(db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action LIKE 'storage.%'").get()).toEqual({ n: 0 });
  });
});
