import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startS3StandIn, type StandIn } from "./helpers/s3-stand-in";
import { tempDir } from "./helpers/temp-dir";

/**
 * The storage layer's own tests, run on each place stored files can be in: the disk, S3-compatible storage once a write
 * has reached it, and S3-compatible storage while a write is still on its way there (read from the outbox).
 */

const dir = tempDir("fuobe-file-store-");
process.env.FUOBE_DATA_DIR = dir;
const { db } = await import("@/server/db");
const store = await import("@/server/file-store");
const s3place = await import("@/server/file-store-s3");
const storage = await import("@/server/storage");
const { fileResponse, storedFileResponse, SVG_CSP } = await import("@/server/file-response");
const { zipStream } = await import("@/server/zip");
const { encodePng } = await import("@/server/png");
const { probeMedia } = await import("@/lib/media-probe");

let s3: StandIn;
beforeAll(async () => {
  s3 = await startS3StandIn();
  s3.connect();
});
afterAll(() => s3.close());

const read = async (stream: AsyncIterable<unknown>) => {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
};
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());
/** The files in a zip (its local entries, each checked against its CRC), after checking that its directory follows. */
function unzip(zip: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const crc = zip.readUInt32LE(at + 14);
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    const data = Buffer.from(zip.subarray(start, start + size));
    expect(zlib.crc32(data) >>> 0).toBe(crc);
    out.push({ name: zip.toString("utf8", at + 30, at + 30 + nameLength), data });
    at = start + size;
  }
  expect(zip.readUInt32LE(at)).toBe(0x02014b50);
  expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  return out;
}
const rel = (name: string) => `outputs/2026-01-02/${name}`;
const outbox = () => (fs.existsSync(path.join(dir, "outbox")) ? fs.readdirSync(path.join(dir, "outbox")) : []);

/** A PNG with ComfyUI-style words saved inside it. */
function pngWithPrompt(words: string): Buffer {
  const png = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200) });
  const body = Buffer.concat([Buffer.from("tEXt"), Buffer.from(`prompt\0${words}`, "latin1")]);
  const chunk = Buffer.concat([Buffer.alloc(4), body, Buffer.alloc(4)]);
  chunk.writeUInt32BE(body.length - 4, 0);
  chunk.writeUInt32BE(zlib.crc32(body) >>> 0, chunk.length - 4);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

function wav(seconds: number): Buffer {
  const rate = 8000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  return buf;
}

type Where = "disk" | "s3" | "s3, on its way";

/** An MP4 (1280x720, 7 s) whose index comes after its media, past the first 1 MiB of the file. */
function clipIndexAtEnd(): Buffer {
  const box = (type: string, ...body: Buffer[]) => {
    const data = Buffer.concat(body);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + data.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  };
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(7000, 16);
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(0x10000, 40);
  tkhd.writeUInt32BE(0x10000, 56);
  tkhd.writeUInt32BE(1280 << 16, 76);
  tkhd.writeUInt32BE(720 << 16, 80);
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(1000, 12);
  mdhd.writeUInt32BE(7000, 16);
  const hdlr = Buffer.alloc(24);
  hdlr.write("vide", 8, "latin1");
  const moov = box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd), box("mdia", box("mdhd", mdhd), box("hdlr", hdlr))));
  return Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isomiso2mp41", "latin1")), box("mdat", Buffer.alloc(1_500_000, 7)), moov]);
}

describe("a stored file's path stays inside the files folder", () => {
  const FILES = store.FILES_DIR;
  const inside = (abs: string) => abs.startsWith(FILES + path.sep);
  /** What absolutePath gives for a path, or "refused" when it throws. */
  const resolved = (p: string) => {
    try {
      return store.absolutePath(p);
    } catch (e) {
      expect((e as Error).message, JSON.stringify(p)).toBe("Invalid path");
      return "refused";
    }
  };

  it("gives a path under the folder for a file's own name, with either slash", () => {
    const want = path.join(FILES, "outputs", "2026-01-02", "a.png");
    expect(store.absolutePath("outputs/2026-01-02/a.png")).toBe(want);
    expect(store.absolutePath(path.join("outputs", "2026-01-02", "a.png"))).toBe(want);
    expect(inside(want)).toBe(true);
  });

  it("refuses a path that climbs out of the folder, and the folder itself", () => {
    const climbs = ["..", "../", "../fuobe.db", "../../x.png", "./../fuobe.db", "outputs/../..", "outputs/../../fuobe.db", "outputs/./../../fuobe.db", "outputs/2026-01-02/../../../fuobe.db", "outputs/../../../../../../../../x.png"];
    const itself = ["", ".", "./", "outputs/..", "outputs/2026-01-02/../..", "../files", `..${path.sep}${path.basename(FILES)}`];
    for (const p of [...climbs, ...itself]) expect(resolved(p), JSON.stringify(p)).toBe("refused");
  });

  it("refuses an absolute path", () => {
    const data = path.dirname(FILES);
    const absolute = [path.join(data, "fuobe.db"), data, path.dirname(data), path.parse(FILES).root, FILES, "/etc/passwd", "/", "/fuobe.db", "//server/share/x.png"];
    for (const p of absolute) expect(resolved(p), JSON.stringify(p)).toBe("refused");
  });

  it("refuses a folder beside it whose name starts with the folder's name", () => {
    const beside = ["../files-old/x.png", "../files2/x.png", "../files.bak/x.png", "../filesx", `${FILES}-old${path.sep}x.png`, `${FILES}2${path.sep}x.png`, `${FILES}.bak${path.sep}x.png`, `${FILES}2`, `${FILES} ${path.sep}x.png`];
    for (const p of beside) expect(resolved(p), JSON.stringify(p)).toBe("refused");
  });

  it("refuses a drive letter, a UNC path and a backslash climb where the system reads them as paths", () => {
    const drive = path.parse(FILES).root.slice(0, 2);
    const other = drive.toUpperCase() === "Z:" ? "Y:" : "Z:";
    const paths = [
      "C:\\Windows\\win.ini",
      "C:/Windows/win.ini",
      `${other}\\x.png`,
      `${other}/x.png`,
      "\\Windows\\win.ini",
      "..\\fuobe.db",
      "outputs\\..\\..\\fuobe.db",
      "outputs\\2026-01-02\\..\\..\\..\\fuobe.db",
      "\\\\server\\share\\x.png",
      "\\\\localhost\\c$\\Windows\\win.ini",
      "\\\\?\\C:\\Windows\\win.ini",
      "\\\\.\\C:\\Windows\\win.ini",
    ];
    for (const p of paths) {
      const r = resolved(p);
      // On Windows each of these is a path outside the folder. Elsewhere a backslash and a colon are a name's own
      // characters, so the same text is one file's name: it is refused, or it stays under the folder.
      if (process.platform === "win32") expect(r, JSON.stringify(p)).toBe("refused");
      else expect(r === "refused" || inside(r), JSON.stringify(p)).toBe(true);
    }
    // A drive letter with no slash after it goes by that drive's current folder: refused, or under the folder.
    for (const p of ["C:fuobe.db", "C:..\\fuobe.db", `${other}x.png`]) {
      const r = resolved(p);
      expect(r === "refused" || inside(r), JSON.stringify(p)).toBe(true);
    }
  });

  it("gives nothing but a refusal or a path under the folder, whatever the text", () => {
    const parts = ["..", ".", "", "outputs", "a.png", "C:", "\\", "..\\", "%2e%2e", "files", "..files", "files..", " ", "\0"];
    for (const x of parts) {
      for (const y of parts) {
        for (const sep of ["/", "\\"]) {
          const p = `${x}${sep}${y}`;
          const r = resolved(p);
          expect(r === "refused" || inside(r), JSON.stringify(p)).toBe(true);
          const q = `outputs${sep}${x}${sep}${y}`;
          const s = resolved(q);
          expect(s === "refused" || inside(s), JSON.stringify(q)).toBe(true);
        }
      }
    }
  });
});

describe.each<Where>(["disk", "s3", "s3, on its way"])("stored files on %s", (where) => {
  const onS3 = where !== "disk";
  const sent = where === "s3";
  /** Each place's files have names of their own. */
  const tag = where.replace(/\W+/g, "-");
  const rel = (name: string) => `outputs/2026-01-02/${tag}-${name}`;
  /** After a write: on "s3" it has reached the storage; on "s3, on its way" it waits in the outbox. */
  const settle = async () => {
    if (sent) expect(await s3place.opsSettled()).toBe(true);
  };

  beforeAll(async () => {
    await s3place.opsSettled();
    await s3.clearFails();
    store.saveStorageState({ active: onS3 ? "s3" : "disk", move: null });
    // "On its way": the storage takes nothing for now, so every write stays in the outbox.
    if (where === "s3, on its way") await s3.fail({ status: 503, times: 1_000_000 });
  });
  afterAll(async () => {
    await s3.clearFails();
    db().prepare("UPDATE storage_ops SET next_at = 0").run();
    await s3place.opsSettled();
    store.saveStorageState({ active: "disk", move: null });
  });

  it("stores a file and reads it back whole, by range, as a stream and at once", async () => {
    const data = crypto.randomBytes(70_000);
    store.putStored(rel("a.bin"), data);
    // Readable at once, before anything else happened.
    expect(store.storedStat(rel("a.bin"))?.size).toBe(70_000);
    await settle();
    expect(store.storedExists(rel("a.bin"))).toBe(true);
    expect(store.storedStat(rel("a.bin"))).toMatchObject({ size: 70_000 });
    // Whole and at once only from this disk; from S3-compatible storage only without holding up the server.
    if (onS3) expect(store.readOnDiskSync(rel("a.bin"))).toBeNull();
    else expect(store.readOnDiskSync(rel("a.bin"))?.equals(data)).toBe(true);
    expect((await store.readStored(rel("a.bin"))).equals(data)).toBe(true);
    expect((await read(store.streamStored(rel("a.bin")))).equals(data)).toBe(true);
    expect((await read(store.streamStored(rel("a.bin"), { start: 100, end: 199 }))).equals(data.subarray(100, 200))).toBe(true);
    const open = store.openStored(rel("a.bin"))!;
    try {
      expect(open.size).toBe(70_000);
      expect(open.read(0, 64).equals(data.subarray(0, 64))).toBe(true);
      expect(open.read(69_990, 70_100).equals(data.subarray(69_990))).toBe(true);
      expect(open.read(5000, 5010).equals(data.subarray(5000, 5010))).toBe(true);
    } finally {
      open.close();
    }
    if (sent) {
      expect((await s3.get(rel("a.bin")))?.equals(data)).toBe(true);
      expect(outbox()).toEqual([]);
    }
    if (onS3) expect(fs.existsSync(path.join(dir, "files", "outputs", "2026-01-02", `${tag}-a.bin`))).toBe(false);
    else expect(fs.readFileSync(store.absolutePath(rel("a.bin"))).equals(data)).toBe(true);
  });

  it("names a file the same with either slash, and refuses a path out of the folder", () => {
    store.putStored(path.join("outputs", "2026-01-02", "slash.txt"), Buffer.from("x"));
    expect(store.storedExists("outputs/2026-01-02/slash.txt")).toBe(true);
    expect(() => store.storedStat("../fuobe.db")).toThrow("Invalid path");
    expect(() => store.putStored("../x.txt", Buffer.from("x"))).toThrow("Invalid path");
    expect(() => store.removeStored("outputs/../../x.txt")).toThrow("Invalid path");
  });

  it("answers for a file that isn't there as the disk does", async () => {
    expect(store.storedStat(rel("none.bin"))).toBeNull();
    expect(store.storedExists(rel("none.bin"))).toBe(false);
    expect(store.openStored(rel("none.bin"))).toBeNull();
    expect(() => store.readOnDiskSync(rel("none.bin"))).toThrow(/ENOENT/);
    await expect(store.readStored(rel("none.bin"))).rejects.toThrow(/ENOENT/);
    await expect(read(store.streamStored(rel("none.bin")))).rejects.toThrow(/ENOENT/);
    await expect(store.localFile(rel("none.bin"))).rejects.toThrow(/ENOENT/);
  });

  it("moves a file in from the scratch folder, replaces a file's bytes, and deletes", async () => {
    const from = path.join(store.scratchDir(), `in-${where.length}.txt`);
    fs.writeFileSync(from, "first");
    store.adoptStored(rel("b.txt"), from);
    expect(fs.existsSync(from)).toBe(false);
    await settle();
    expect((await store.readStored(rel("b.txt"))).toString()).toBe("first");
    store.replaceStored(rel("b.txt"), Buffer.from("second, longer"));
    expect((await store.readStored(rel("b.txt"))).toString()).toBe("second, longer");
    await settle();
    expect(store.storedStat(rel("b.txt"))?.size).toBe(14);
    expect((await store.readStored(rel("b.txt"))).toString()).toBe("second, longer");
    store.removeStored(rel("b.txt"));
    // Gone at once, wherever its bytes were.
    expect(store.storedStat(rel("b.txt"))).toBeNull();
    await expect(store.readStored(rel("b.txt"))).rejects.toThrow(/ENOENT/);
    expect((await storedFileResponse(new Request("http://localhost:3000/api/files/x"), rel("b.txt"))).status).toBe(404);
    await settle();
    if (sent) expect(await s3.get(rel("b.txt"))).toBeNull();
    // Deleting it again is fine.
    store.removeStored(rel("b.txt"));
  });

  it("gives a tool a path on this disk, and takes the copy back", async () => {
    store.putStored(rel("c.txt"), Buffer.from("for a tool"));
    await settle();
    const local = await store.localFile(rel("c.txt"));
    expect(fs.readFileSync(local.path, "utf8")).toBe("for a tool");
    local.release();
    if (sent) expect(fs.existsSync(local.path)).toBe(false);
    else if (!onS3) expect(local.path).toBe(store.absolutePath(rel("c.txt")));
    expect(await store.withLocalFile(rel("c.txt"), (file) => fs.readFileSync(file, "utf8"))).toBe("for a tool");
    expect(fs.readdirSync(store.scratchDir()).filter((n) => n.startsWith("stored-"))).toEqual([]);
    expect((await store.readStored(rel("c.txt"))).toString()).toBe("for a tool");
  });

  it("keeps storage.ts as it was: save, adopt, read by id and by address, the first bytes, a header's facts, rewrite, delete", async () => {
    const sound = wav(2);
    const a = storage.saveFile({ data: sound, contentType: "audio/wav", name: "two.wav", source: "upload" });
    expect(a).toMatchObject({ size: sound.length, kind: "audio", contentType: "audio/wav" });
    expect(a.url).toMatch(/^\/api\/files\/uploads\/\d{4}-\d\d-\d\d\/[\w-]{12}\.wav$/);
    await settle();
    expect((await storage.readRef(a.id)).data.equals(sound)).toBe(true);
    expect(await storage.readRef(a.url)).toMatchObject({ contentType: "audio/wav", name: path.basename(a.url) });
    expect(storage.localHead(a.url, 12)?.toString("latin1")).toBe("RIFF" + sound.toString("latin1", 4, 8) + "WAVE");
    expect(storage.localHead(a.id)?.equals(sound)).toBe(true);
    expect(storage.storedMedia(a.url)).toEqual({ info: probeMedia(new Uint8Array(sound)) });
    expect(storage.storedMedia(a.url)?.info?.duration).toBeCloseTo(2, 1);
    expect(storage.storedMedia("/api/files/uploads/2026-01-02/none.wav")).toBeNull();
    expect(storage.localHead("/api/files/uploads/2026-01-02/none.wav")).toBeNull();

    const from = path.join(storage.scratchDir(), `adopt-${where.length}.png`);
    const picture = encodePng({ width: 3, height: 2, data: Buffer.alloc(24, 9) });
    fs.writeFileSync(from, picture);
    const b = storage.adoptFile({ from, contentType: "image/png", source: "generation" });
    expect(b.size).toBe(picture.length);
    expect(b.relPath.split(path.sep)[0]).toBe("outputs");
    await settle();
    expect((await storage.readRef(b.url)).data.equals(picture)).toBe(true);

    const next = encodePng({ width: 1, height: 1, data: Buffer.alloc(4, 1) });
    expect(storage.rewriteAsset(b.id, next)?.size).toBe(next.length);
    await settle();
    expect(storage.getAsset(b.id)?.size).toBe(next.length);
    expect((await storage.readRef(b.id)).data.equals(next)).toBe(true);

    storage.deleteAsset(a.id);
    expect(storage.getAsset(a.id)).toBeNull();
    expect(store.storedStat(a.relPath)).toBeNull();
    await expect(storage.readRef(a.url)).rejects.toThrow(/ENOENT/);
    await settle();
    if (sent) expect((await s3.keys()).some((k) => k.endsWith(path.basename(a.url)))).toBe(false);
  });

  it("serves a file with the same rules: ranges, nosniff, a sandbox, a private cache, 404 when gone", async () => {
    const data = Buffer.from("0123456789abcdefghij");
    store.putStored(rel("d.txt"), data);
    store.putStored(rel("e.svg"), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    await settle();
    const ask = (name: string, init?: RequestInit, q = "") => storedFileResponse(new Request(`http://localhost:3000/api/files/${rel(name)}${q}`, init), rel(name));
    const whole = await ask("d.txt");
    expect(whole.status).toBe(200);
    expect(Object.fromEntries(whole.headers)).toMatchObject({
      "content-type": "text/plain; charset=utf-8",
      "content-length": "20",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    });
    expect((await bytes(whole)).equals(data)).toBe(true);
    const part = await ask("d.txt", { headers: { range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/20");
    expect(await part.text()).toBe("2345");
    const tail = await ask("d.txt", { headers: { range: "bytes=-4" } });
    expect(tail.headers.get("content-range")).toBe("bytes 16-19/20");
    expect(await tail.text()).toBe("ghij");
    const past = await ask("d.txt", { headers: { range: "bytes=50-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */20");
    expect((await ask("d.txt", undefined, "?download=my%20file.txt")).headers.get("content-disposition")).toBe('attachment; filename="my_file.txt"');
    const svg = await ask("e.svg");
    expect(svg.headers.get("content-security-policy")).toBe(SVG_CSP);
    expect(svg.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await ask("none.txt")).status).toBe(404);
    expect((await storedFileResponse(new Request("http://localhost:3000/x"), "../fuobe.db")).status).toBe(400);
    // The same from the plain function the routes used before.
    expect(await fileResponse(new Request("http://localhost:3000/x"), rel("d.txt")).text()).toBe(data.toString());
    // Never a cache others share, whatever a route asks for.
    for (const cache of [undefined, "no-store", "private, max-age=300"]) {
      const value = (await storedFileResponse(new Request("http://localhost:3000/x"), rel("d.txt"), { cache })).headers.get("cache-control")!;
      expect(value).not.toMatch(/public|s-maxage/);
    }
  });

  it("serves a shared file without the words saved inside it, the same size, by range too", async () => {
    const png = pngWithPrompt("a secret prompt for the model");
    store.putStored(rel("f.png"), png);
    await settle();
    const ask = (init?: RequestInit) => storedFileResponse(new Request("http://localhost:3000/s/t/f/x", init), rel("f.png"), { clean: true, cache: "private, max-age=300" });
    const clean = await bytes(await ask());
    expect(clean.length).toBe(png.length);
    expect(clean.toString("latin1")).not.toContain("secret prompt");
    expect(png.toString("latin1")).toContain("secret prompt");
    const part = await ask({ headers: { range: "bytes=30-80" } });
    expect(part.status).toBe(206);
    expect((await bytes(part)).equals(clean.subarray(30, 81))).toBe(true);
    // As it is for its owner.
    expect((await bytes(await storedFileResponse(new Request("http://localhost:3000/x"), rel("f.png")))).equals(png)).toBe(true);
    expect(fs.readdirSync(store.scratchDir()).filter((n) => n.startsWith("stored-"))).toEqual([]);
  });

  it("zips stored files", async () => {
    store.putStored(rel("g.txt"), Buffer.from("zipped words"));
    await settle();
    const zip = await read(zipStream([{ name: "g.txt", rel: rel("g.txt"), size: 12 }]) as unknown as AsyncIterable<Uint8Array>);
    expect(zip.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
    expect(zip.toString("latin1")).toContain("zipped words");
  });
});

describe("files in S3-compatible storage", () => {
  beforeAll(() => store.saveStorageState({ active: "s3", move: null }));
  afterAll(async () => {
    await s3.clearFails();
    db().prepare("UPDATE storage_ops SET next_at = 0").run();
    await s3place.opsSettled();
    store.saveStorageState({ active: "disk", move: null });
  });

  it("checks a size without asking the storage, and reads a file's start once", async () => {
    const data = crypto.randomBytes(200_000);
    store.putStored(rel("h.bin"), data);
    expect(await s3place.opsSettled()).toBe(true);
    // (The start of a file just sent is at hand: forgotten here, as after a restart.)
    globalThis.__fuobeStoredHeads?.clear();
    await s3.clearRequests();
    for (let i = 0; i < 20; i++) expect(store.storedStat(rel("h.bin"))?.size).toBe(200_000);
    expect(await s3.requests()).toEqual([]);
    for (let i = 0; i < 3; i++) {
      const open = store.openStored(rel("h.bin"))!;
      expect(open.read(0, 64).equals(data.subarray(0, 64))).toBe(true);
      expect(open.read(1000, 2000).equals(data.subarray(1000, 2000))).toBe(true);
      open.close();
    }
    expect((await s3.requests()).filter((r) => r.method === "GET")).toHaveLength(1);
  });

  it("stores a file with its sha-256, checks it there, and keeps nothing on this disk after", async () => {
    const data = Buffer.from("checked on arrival");
    store.putStored(rel("i.txt"), data);
    expect(outbox()).toHaveLength(1);
    expect(await s3place.opsSettled()).toBe(true);
    expect(outbox()).toEqual([]);
    expect(db().prepare("SELECT size, sha256 FROM storage_objects WHERE rel = ?").get(rel("i.txt"))).toEqual({ size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") });
    expect(fs.existsSync(path.join(dir, "files", "outputs", "2026-01-02", "i.txt"))).toBe(false);
  });

  it("keeps a write readable while the storage is away, and sends it when the storage is back", async () => {
    await s3.fail({ status: 503, times: 1_000_000 });
    store.putStored(rel("j.txt"), Buffer.from("waits here"));
    expect(await s3place.opsSettled()).toBe(false);
    expect(await s3.get(rel("j.txt"))).toBeNull();
    expect((await store.readStored(rel("j.txt"))).toString()).toBe("waits here");
    expect(s3place.opsWaiting()).toBe(1);
    await s3.clearFails();
    db().prepare("UPDATE storage_ops SET next_at = 0").run();
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.get(rel("j.txt")))?.toString()).toBe("waits here");
    expect((await store.readStored(rel("j.txt"))).toString()).toBe("waits here");
  });

  it("a copy the storage holds differently is not counted as stored", async () => {
    await s3.damage(rel("k.txt"));
    store.putStored(rel("k.txt"), Buffer.from("must arrive whole"));
    expect(await s3place.opsSettled()).toBe(false);
    // Still read from this disk, where it is whole.
    expect((await store.readStored(rel("k.txt"))).toString()).toBe("must arrive whole");
    expect(db().prepare("SELECT 1 FROM storage_objects WHERE rel = ?").get(rel("k.txt"))).toBeUndefined();
    await s3.damage(rel("k.txt"), false);
    db().prepare("UPDATE storage_ops SET next_at = 0").run();
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.get(rel("k.txt")))?.toString()).toBe("must arrive whole");
  });

  it("a delete right after a write leaves nothing in the storage, and a write over a write keeps the last", async () => {
    store.putStored(rel("l.txt"), Buffer.from("short-lived"));
    store.removeStored(rel("l.txt"));
    store.putStored(rel("m.txt"), Buffer.from("one"));
    store.replaceStored(rel("m.txt"), Buffer.from("two"));
    store.replaceStored(rel("m.txt"), Buffer.from("three"));
    expect(await s3place.opsSettled()).toBe(true);
    expect(await s3.get(rel("l.txt"))).toBeNull();
    expect((await s3.get(rel("m.txt")))?.toString()).toBe("three");
    expect(outbox()).toEqual([]);
    expect(s3place.opsWaiting()).toBe(0);
  });

  it("clears outbox files a cut-short write left, once they are old", () => {
    const stray = path.join(s3place.outboxDir(), "stray-file");
    fs.writeFileSync(stray, "x");
    s3place.sweepOutbox();
    expect(fs.existsSync(stray)).toBe(true);
    s3place.sweepOutbox(Date.now() + 11 * 60_000);
    expect(fs.existsSync(stray)).toBe(false);
  });

  it("reads a large file without holding up the server: a timer keeps its pace all through, as it can't while a read waits", async () => {
    const data = crypto.randomBytes(24 * 1024 * 1024 + 123);
    store.putStored(rel("large.bin"), data);
    expect(await s3place.opsSettled()).toBe(true);
    // The storage gives it slowly: 256 KiB, then 10 ms, and so on (one to two seconds for the whole file).
    await s3.slow(rel("large.bin"), 10);
    await s3.clearRequests();
    /** Runs `read` while a timer asks to run every 5 ms; gives what `read` gave and the longest time the timer waited. */
    const timed = async <T>(read: () => T | Promise<T>) => {
      const ticks: number[] = [performance.now()];
      const timer = setInterval(() => ticks.push(performance.now()), 5);
      try {
        const got = await read();
        ticks.push(performance.now());
        return { got, ticks: ticks.length - 2, longest: Math.max(...ticks.slice(1).map((t, i) => t - ticks[i])) };
      } finally {
        clearInterval(timer);
      }
    };
    try {
      const whole = await timed(() => store.readStored(rel("large.bin")));
      expect(whole.got.equals(data)).toBe(true);
      expect(whole.ticks).toBeGreaterThan(50);
      expect(whole.longest).toBeLessThan(500);
      const stream = await timed(() => read(store.streamStored(rel("large.bin"))));
      expect(stream.got.equals(data)).toBe(true);
      expect(stream.longest).toBeLessThan(500);
      const copy = await timed(() => store.withLocalFile(rel("large.bin"), (file) => fs.readFileSync(file)));
      expect(copy.got.equals(data)).toBe(true);
      expect(copy.longest).toBeLessThan(500);
      // The same timer, while a read of 2 MiB is waited for (the start of a file nothing fetched ahead): it can't run at all.
      const waited = await timed(() => {
        const open = store.openStored(rel("large.bin"))!;
        try {
          return open.read(4 * 1024 * 1024, 6 * 1024 * 1024);
        } finally {
          open.close();
        }
      });
      expect(waited.got.equals(data.subarray(4 * 1024 * 1024, 6 * 1024 * 1024))).toBe(true);
      expect(waited.ticks).toBe(0);
      expect(waited.longest).toBeGreaterThan(50);
      // Asked of the storage in parts of 1 MiB.
      expect((await s3.requests()).filter((r) => r.method === "GET" && r.key === rel("large.bin"))).toHaveLength(3 + 2);
    } finally {
      await s3.slow(rel("large.bin"), 0);
    }
    // No whole file is read at once from the storage: that read is for files on this disk only.
    await s3.clearRequests();
    expect(store.readOnDiskSync(rel("large.bin"))).toBeNull();
    expect(await s3.requests()).toEqual([]);
    store.removeStored(rel("large.bin"));
    expect(await s3place.opsSettled()).toBe(true);
  }, 30_000);

  it("a shared file's clean-up is worked out from one copy, however many ask at once", async () => {
    const png = pngWithPrompt("words that stay private");
    store.putStored(rel("many.png"), png);
    expect(await s3place.opsSettled()).toBe(true);
    await s3.clearRequests();
    const ask = () => storedFileResponse(new Request("http://localhost:3000/s/t/f/x"), rel("many.png"), { clean: true });
    const answers = await Promise.all(Array.from({ length: 5 }, async () => bytes(await ask())));
    for (const a of answers) {
      expect(a.length).toBe(png.length);
      expect(a.toString("latin1")).not.toContain("words that stay private");
    }
    const gets = async () => (await s3.requests()).filter((r) => r.method === "GET" && r.key === rel("many.png")).length;
    // One copy for the clean-up, then each answer's own stream.
    expect(await gets()).toBe(6);
    await bytes(await ask());
    expect(await gets()).toBe(7);
  });

  it("a shared file the storage can't give just now answers 503, not 404", async () => {
    store.putStored(rel("later.png"), pngWithPrompt("more private words"));
    expect(await s3place.opsSettled()).toBe(true);
    await s3.fail({ method: "GET", key: rel("later.png"), status: 500, times: 1 });
    const ask = () => storedFileResponse(new Request("http://localhost:3000/s/t/f/x"), rel("later.png"), { clean: true, headers: { "X-Content-Type-Options": "nosniff" } });
    const busy = await ask();
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(busy.headers.get("cache-control")).toBe("no-store");
    expect((await ask()).status).toBe(200);
  });

  it("fetches the start and the header of a run's input files ahead, so the checks that are waited for ask the storage nothing", async () => {
    const clipBytes = clipIndexAtEnd();
    const sound = wav(2);
    const tune = storage.saveFile({ data: sound, contentType: "audio/wav", name: "ahead.wav", source: "upload" });
    const clip = storage.saveFile({ data: clipBytes, contentType: "video/mp4", name: "ahead.mp4", source: "upload" });
    expect(await s3place.opsSettled()).toBe(true);
    // As objects put in the bucket another way: no facts noted with them.
    db().prepare("UPDATE storage_objects SET facts = NULL").run();
    globalThis.__fuobeStoredHeads?.clear();
    await s3.clearRequests();
    const gets = async () => (await s3.requests()).filter((r) => r.method === "GET").length;
    await storage.warmInputs({ audio: tune.url, videos: [clip.id], other: ["16:9", "https://elsewhere.example/x.png", "/api/files/uploads/2026-01-02/none.png"] });
    // The start of each file, and the clip's index.
    const fetched = await gets();
    expect(fetched).toBe(3);
    const ask = () => [
      storage.localHead(tune.url, 12)?.toString("latin1"),
      storage.storedMedia(tune.url),
      storage.storedMedia(clip.url),
      storage.storedMedia(clip.url, { allContainers: true }),
      storage.localHead(clip.id, 64)?.toString("latin1"),
    ];
    const ahead = ask();
    expect(ahead[1]).toEqual({ info: probeMedia(new Uint8Array(sound)) });
    expect(ahead[2]).toMatchObject({ info: { duration: 7, width: 1280, height: 720 } });
    expect(await gets()).toBe(fetched);
    // Asked again: nothing more is fetched.
    await storage.warmInputs({ audio: tune.url, videos: [clip.id] });
    expect(await gets()).toBe(fetched);
    // The same answers as the checks work out by themselves.
    globalThis.__fuobeStoredFacts?.clear();
    expect(ask()).toEqual(ahead);
    expect(await gets()).toBeGreaterThan(fetched);
  });

  it("keeps each file in the storage with its own type", async () => {
    const types: Record<string, string> = {
      "t.png": "image/png",
      "t.jpg": "image/jpeg",
      "t.mp4": "video/mp4",
      "t.wav": "audio/wav",
      "t.glb": "model/gltf-binary",
      "t.json": "application/json",
      "t.zip": "application/zip",
      // A picture that can carry script is kept as plain bytes, so a bucket served directly never runs it.
      "t.svg": "application/octet-stream",
      "t.unknown": "application/octet-stream",
    };
    for (const name of Object.keys(types)) store.putStored(rel(name), Buffer.from(name));
    expect(await s3place.opsSettled()).toBe(true);
    for (const [name, type] of Object.entries(types)) expect(await s3.type(rel(name)), name).toBe(type);
  });

  it("checks a chat picture kept in the storage with no read that holds up the server", async () => {
    const { ownPicture } = await import("@/server/chat/files");
    const pic = storage.saveFile({ data: encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 50) }), contentType: "image/png", name: "chat.png", source: "upload" });
    expect(await s3place.opsSettled()).toBe(true);
    globalThis.__fuobeStoredHeads?.clear();
    const bridge = globalThis.__fuobeSyncHttp;
    // A read that waits for the storage fails from here on.
    globalThis.__fuobeSyncHttp = { port: {} } as never;
    try {
      expect(await ownPicture("owner", pic.url)).toBe(pic.url);
      expect(await ownPicture("owner", "/api/files/uploads/2026-01-02/none.png")).toBeNull();
    } finally {
      globalThis.__fuobeSyncHttp = bridge;
    }
  });

  it("answers every check a run, a price check, a chat or a draft makes from the facts noted as a file was stored: with the storage slow, nothing is fetched and nothing holds up the server", async () => {
    const { ownPicture } = await import("@/server/chat/files");
    const { imageSize } = await import("@/lib/image-size");
    const picture = encodePng({ width: 7, height: 3, data: Buffer.alloc(84, 90) });
    const clipBytes = clipIndexAtEnd();
    const sound = wav(2);
    const photo = storage.saveFile({ data: picture, contentType: "image/png", name: "facts.png", source: "upload" });
    const clip = storage.saveFile({ data: clipBytes, contentType: "video/mp4", name: "facts.mp4", source: "upload" });
    const tune = storage.saveFile({ data: sound, contentType: "audio/wav", name: "facts.wav", source: "upload" });
    expect(await s3place.opsSettled()).toBe(true);
    // As after a restart: nothing at hand in memory. The storage gives each file slowly (2 s after its first 256 KiB).
    globalThis.__fuobeStoredHeads?.clear();
    globalThis.__fuobeStoredFacts?.clear();
    for (const a of [photo, clip, tune]) await s3.slow(a.relPath, 2000);
    await s3.clearRequests();
    try {
      const began = performance.now();
      // The picture's size (a run's frame size, a portrait's shape, a hosted run's size, Marketing's start frame, Layers).
      const size = storage.pictureSize(photo.url);
      // A clip's and a sound's facts (dub, Katana, the audio tools, Cinema, Regenerate, a hosted run, a draft's checks).
      const media = [storage.storedMedia(clip.url), storage.storedMedia(clip.url, { allContainers: true }), storage.storedMedia(tune.url)];
      // A file's kind by its first bytes (a chat picture).
      const first = storage.localHead(photo.url, 64);
      const took = performance.now() - began;
      expect(await ownPicture("owner", photo.url)).toBe(photo.url);
      expect(size).toEqual(imageSize(picture));
      expect(media[0]).toMatchObject({ info: { duration: 7, width: 1280, height: 720 } });
      expect(media[1]).toEqual(media[0]);
      expect(media[2]).toEqual({ info: probeMedia(new Uint8Array(sound)) });
      expect(first?.equals(picture.subarray(0, 64))).toBe(true);
      // Nothing was asked of the storage, and the checks took no time the server could have spent on others.
      expect(await s3.requests()).toEqual([]);
      expect(took).toBeLessThan(200);
      // The same answers as the checks work out from the bytes themselves, with no facts noted.
      db().prepare("UPDATE storage_objects SET facts = NULL").run();
      for (const a of [photo, clip, tune]) await s3.slow(a.relPath, 0);
      expect(storage.pictureSize(photo.url)).toEqual(size);
      expect([storage.storedMedia(clip.url), storage.storedMedia(clip.url, { allContainers: true }), storage.storedMedia(tune.url)]).toEqual(media);
    } finally {
      for (const a of [photo, clip, tune]) await s3.slow(a.relPath, 0);
    }
  });

  it("a read that waits gives up after 3 s, isn't asked again, and reads that wait are refused at once for a while after", { timeout: 30_000 }, async () => {
    const data = crypto.randomBytes(2 * 1024 * 1024);
    store.putStored(rel("slow.bin"), data);
    store.putStored(rel("other.bin"), data.subarray(0, 4096));
    expect(await s3place.opsSettled()).toBe(true);
    // Objects with no facts noted and nothing at hand: their start can only be read by waiting for the storage.
    db().prepare("UPDATE storage_objects SET facts = NULL").run();
    globalThis.__fuobeStoredHeads?.clear();
    await s3.slow(rel("slow.bin"), 10_000);
    await s3.clearRequests();
    const waited = (name: string) => {
      const began = performance.now();
      const open = store.openStored(rel(name))!;
      try {
        open.read(0, 64);
        return { ok: true, took: performance.now() - began };
      } catch (e) {
        return { ok: false, error: (e as Error).message, took: performance.now() - began };
      } finally {
        open.close();
      }
    };
    try {
      const first = waited("slow.bin");
      expect(first).toMatchObject({ ok: false, error: "The storage didn't answer in time" });
      expect(first.took).toBeGreaterThan(2_500);
      expect(first.took).toBeLessThan(5_000);
      // Not asked a second time.
      expect((await s3.requests()).filter((r) => r.method === "GET" && r.key === rel("slow.bin"))).toHaveLength(1);
      // For a while, every read that waits is refused at once, whatever the file: the server is held up once, not at each check.
      for (const name of ["slow.bin", "other.bin"]) {
        const again = waited(name);
        expect(again).toMatchObject({ ok: false, error: "The storage was slow to answer just now" });
        expect(again.took).toBeLessThan(50);
      }
      // Reads that don't wait go on as ever.
      expect((await store.readStored(rel("other.bin"))).equals(data.subarray(0, 4096))).toBe(true);
      // After the pause, reads that wait are asked again.
      globalThis.__fuobeSyncHttpPausedUntil = Date.now() - 1;
      expect(waited("other.bin")).toMatchObject({ ok: true });
    } finally {
      await s3.slow(rel("slow.bin"), 0);
      globalThis.__fuobeSyncHttpPausedUntil = 0;
    }
  });

  it("keeps a request's read-ahead for its checks however many other files are read meanwhile, and lets the oldest others go past 64 MiB", { timeout: 60_000 }, async () => {
    const part = crypto.randomBytes(1024 * 1024);
    store.putStored(rel("asked.bin"), part);
    store.putStored(rel("older.bin"), part);
    expect(await s3place.opsSettled()).toBe(true);
    db().prepare("UPDATE storage_objects SET facts = NULL").run();
    globalThis.__fuobeStoredHeads?.clear();
    // older.bin's first bytes are read the way a check reads them; asked.bin's are fetched ahead for a request.
    const open = store.openStored(rel("older.bin"))!;
    open.read(0, 64);
    open.close();
    expect(await store.warmStored(rel("asked.bin"))).not.toBeNull();
    // Meanwhile 70 more files are sent: each keeps its first MiB at hand.
    for (let i = 0; i < 70; i++) store.putStored(rel(`flood-${i}.bin`), part);
    expect(await s3place.opsSettled()).toBe(true);
    const kept = globalThis.__fuobeStoredHeads!;
    const bytes = [...kept.values()].reduce((n, k) => n + k.head.length, 0);
    expect(bytes).toBeLessThanOrEqual(65 * 1024 * 1024 + 1);
    const at = (name: string) => [...kept.keys()].some((k) => k.startsWith(`${rel(name)}:`));
    expect(at("older.bin")).toBe(false);
    expect(at("asked.bin")).toBe(true);
    // Its check reads it from memory.
    await s3.clearRequests();
    const asked = store.openStored(rel("asked.bin"))!;
    expect(asked.read(0, 64).equals(part.subarray(0, 64))).toBe(true);
    asked.close();
    expect(await s3.requests()).toEqual([]);
  });

  it("has the first bytes of a file it just sent at hand: reading them asks the storage nothing", async () => {
    const data = crypto.randomBytes(5000);
    store.putStored(rel("fresh.bin"), data);
    expect(await s3place.opsSettled()).toBe(true);
    await s3.clearRequests();
    const open = store.openStored(rel("fresh.bin"))!;
    try {
      expect(open.read(0, 5000).equals(data)).toBe(true);
    } finally {
      open.close();
    }
    expect(await s3.requests()).toEqual([]);
  });

  it("a zip reads each stored file from the storage once, and bytes that don't match its CRC end it with an error", async () => {
    const one = crypto.randomBytes(300_000);
    const two = crypto.randomBytes(5000);
    const three = crypto.randomBytes(70_000);
    store.putStored(rel("z1.bin"), one);
    store.putStored(rel("z2.bin"), two);
    expect(await s3place.opsSettled()).toBe(true);
    // One put in the bucket by another tool: nothing here knows its CRC.
    await s3.set(rel("z3.bin"), three, true);
    s3place.recordObject(rel("z3.bin"), three.length, null);
    const entries = [
      { name: "one.bin", rel: rel("z1.bin"), size: one.length },
      { name: "two.bin", rel: rel("z2.bin"), size: two.length },
      { name: "three.bin", rel: rel("z3.bin"), size: three.length },
      { name: "prompts.txt", data: Buffer.from("the words"), size: 9 },
    ];
    const want = [
      { name: "one.bin", data: one },
      { name: "two.bin", data: two },
      { name: "three.bin", data: three },
      { name: "prompts.txt", data: Buffer.from("the words") },
    ];
    const gets = async () => (await s3.requests()).filter((r) => r.method === "GET").map((r) => r.key);
    for (let i = 0; i < 2; i++) {
      await s3.clearRequests();
      const zip = await read(zipStream(entries) as unknown as AsyncIterable<Uint8Array>);
      expect(unzip(zip)).toEqual(want);
      // Once each, the first time too (the third's CRC, worked out then, is kept for the next).
      expect((await gets()).sort()).toEqual([rel("z1.bin"), rel("z2.bin"), rel("z3.bin")]);
    }
    expect(fs.readdirSync(store.scratchDir()).filter((n) => n.startsWith("stored-"))).toEqual([]);
    // A CRC noted that isn't the one of the bytes the storage gives (a file changed meanwhile): no broken file in a zip.
    db().prepare("UPDATE storage_objects SET crc32 = 1 WHERE rel = ?").run(rel("z2.bin"));
    await expect(read(zipStream(entries) as unknown as AsyncIterable<Uint8Array>)).rejects.toThrow(/two\.bin changed while it was zipped/);
  });

  it("an output kept as evidence is written from the storage, and the file is gone from it after", async () => {
    const { removeOutputs, evidenceDir } = await import("@/server/takedown");
    const data = crypto.randomBytes(300_000);
    const a = storage.saveFile({ data, contentType: "image/png", source: "generation" });
    const key = a.relPath.split(path.sep).join("/");
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.get(key))?.equals(data)).toBe(true);
    expect(await removeOutputs({ assetIds: [a.id] }, true)).toBe(1);
    expect(fs.readFileSync(path.join(evidenceDir(), `${a.id}.png`)).equals(data)).toBe(true);
    expect(storage.getAsset(a.id)).toBeNull();
    expect(await s3place.opsSettled()).toBe(true);
    expect(await s3.get(key)).toBeNull();
  });

  it("says plainly when the connection isn't set, and never names the secret", async () => {
    const keep = process.env.FUOBE_S3_SECRET;
    delete process.env.FUOBE_S3_SECRET;
    try {
      await expect(read(s3place.s3Stream(rel("h.bin")))).rejects.toThrow(s3place.NOT_CONNECTED);
    } finally {
      process.env.FUOBE_S3_SECRET = keep;
    }
    expect(s3place.NOT_CONNECTED).not.toContain(s3.secret);
  });
});

describe("two servers sending one outbox", () => {
  const sha = (d: Buffer) => crypto.createHash("sha256").update(d).digest("hex");
  const held = async (n: number) => {
    for (let i = 0; i < 600 && (await s3.holding()) !== n; i++) await new Promise((r) => setTimeout(r, 5));
    expect(await s3.holding()).toBe(n);
  };
  type Carrier = NonNullable<typeof globalThis.__fuobeStorageOps>;
  let first: Carrier | undefined;

  /** From here on this process is a second server on the same data: it has a carrier of its own for the outbox. */
  function asSecondServer(): void {
    first = globalThis.__fuobeStorageOps;
    globalThis.__fuobeStorageOps = undefined;
  }
  /** The second server has done what it would do by itself; this process is the first server again. */
  async function asFirstServer(): Promise<void> {
    const second = globalThis.__fuobeStorageOps;
    await second?.running;
    if (second?.timer) clearTimeout(second.timer);
    globalThis.__fuobeStorageOps = first;
    first = undefined;
  }

  beforeAll(async () => {
    await s3place.opsSettled();
    store.saveStorageState({ active: "s3", move: null });
  });
  afterAll(async () => {
    if (first) await asFirstServer();
    await s3.release();
    await s3place.opsSettled();
    store.saveStorageState({ active: "disk", move: null });
  });

  it("a newer write of a file is the last one the storage gets, though an older one was still on its way", async () => {
    const name = rel("two-write.bin");
    const older = crypto.randomBytes(9000);
    const newer = Buffer.from("the newer bytes");
    await s3.clearRequests();
    await s3.hold({ method: "PUT", key: name });
    store.putStored(name, older);
    await held(1);
    // The other server rewrites the file meanwhile.
    asSecondServer();
    store.replaceStored(name, newer);
    await asFirstServer();
    // It sent nothing for the file: the request on its way is the first server's, and so is what comes after it.
    expect((await s3.requests()).filter((r) => r.key === name)).toEqual([]);
    expect((await store.readStored(name)).equals(newer)).toBe(true);
    await s3.release();
    expect(await s3place.opsSettled()).toBe(true);
    expect((await s3.requests()).filter((r) => r.key === name && r.method === "PUT")).toHaveLength(2);
    expect((await s3.get(name))?.equals(newer)).toBe(true);
    expect(db().prepare("SELECT size, sha256 FROM storage_objects WHERE rel = ?").get(name)).toEqual({ size: newer.length, sha256: sha(newer) });
    expect((await store.readStored(name)).equals(newer)).toBe(true);
    expect(s3place.opsWaiting()).toBe(0);
    expect(outbox()).toEqual([]);
  });

  it("a file deleted while its write was still on its way is not in the storage after", async () => {
    const name = rel("two-delete.bin");
    await s3.clearRequests();
    await s3.hold({ method: "PUT", key: name });
    store.putStored(name, Buffer.from("deleted by its owner"));
    await held(1);
    asSecondServer();
    store.removeStored(name);
    await asFirstServer();
    expect((await s3.requests()).filter((r) => r.key === name)).toEqual([]);
    expect(store.storedExists(name)).toBe(false);
    await s3.release();
    expect(await s3place.opsSettled()).toBe(true);
    // The write landed, and the delete after it.
    expect((await s3.requests()).filter((r) => r.key === name && (r.method === "PUT" || r.method === "DELETE")).map((r) => r.method)).toEqual(["PUT", "DELETE"]);
    expect(await s3.get(name)).toBeNull();
    expect(db().prepare("SELECT 1 FROM storage_objects WHERE rel = ?").get(name)).toBeUndefined();
    expect(store.storedExists(name)).toBe(false);
    expect(s3place.opsWaiting()).toBe(0);
    expect(outbox()).toEqual([]);
  });

  it("a server that is gone gives up its hold on a file after a while, and another sends it", async () => {
    const name = rel("two-gone.bin");
    store.putStored(name, Buffer.from("sent by the one that is left"));
    // As a server that stopped in the middle of sending it left the row.
    db().prepare("UPDATE storage_ops SET claim = 'a-server-that-is-gone', claim_until = ? WHERE rel = ?").run(Date.now() + 60_000, name);
    expect(await s3place.opsSettled(name)).toBe(false);
    expect(await s3.get(name)).toBeNull();
    db().prepare("UPDATE storage_ops SET claim_until = ? WHERE rel = ?").run(Date.now() - 1, name);
    expect(await s3place.opsSettled(name)).toBe(true);
    expect((await s3.get(name))?.toString()).toBe("sent by the one that is left");
  });
});
