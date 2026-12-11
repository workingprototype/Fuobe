import "server-only";
import fs from "node:fs";
import zlib from "node:zlib";
import { forgetCrc, knownCrc, localFile, noteCrc, storedStat, streamStored } from "./file-store";
import { crc32 } from "./png";

/** Minimal ZIP writers (stored, no compression): media files are already compressed. */

/** MS-DOS date and time of a timestamp (zip headers). */
function dosTime(ts: number): { time: number; date: number } {
  const d = new Date(ts);
  if (d.getFullYear() < 1980) return { time: 0, date: (1 << 5) | 1 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function localHeader(name: Buffer, crc: number, size: number, when: { time: number; date: number }): Buffer {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4); // version needed
  head.writeUInt16LE(0x0800, 6); // UTF-8 names
  head.writeUInt16LE(0, 8); // stored
  head.writeUInt16LE(when.time, 10);
  head.writeUInt16LE(when.date, 12);
  head.writeUInt32LE(crc, 14);
  head.writeUInt32LE(size, 18);
  head.writeUInt32LE(size, 22);
  head.writeUInt16LE(name.length, 26);
  return head;
}

function centralHeader(name: Buffer, crc: number, size: number, offset: number, when: { time: number; date: number }): Buffer {
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(20, 4);
  dir.writeUInt16LE(20, 6);
  dir.writeUInt16LE(0x0800, 8);
  dir.writeUInt16LE(when.time, 12);
  dir.writeUInt16LE(when.date, 14);
  dir.writeUInt32LE(crc, 16);
  dir.writeUInt32LE(size, 20);
  dir.writeUInt32LE(size, 24);
  dir.writeUInt16LE(name.length, 28);
  dir.writeUInt32LE(offset, 42);
  return dir;
}

function endRecord(count: number, cdSize: number, cdOffset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(cdOffset, 16);
  return end;
}

/** A zip of in-memory files — enough for training datasets and download kits. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const when = { time: 0, date: (1 << 5) | 1 };
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    const head = localHeader(name, crc, f.data.length, when);
    local.push(head, name, f.data);
    central.push(centralHeader(name, crc, f.data.length, offset, when), name);
    offset += head.length + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  return Buffer.concat([...local, cd, endRecord(files.length, cd.length, offset)]);
}

/** A stored file (`rel`: its path under the files folder), or a small one made in memory (`data`: the prompts.txt of a download). */
export type ZipEntry = { name: string; size: number } & ({ rel: string; data?: undefined } | { data: Buffer; rel?: undefined });

async function fileCrc(file: string): Promise<number> {
  let crc = 0;
  for await (const chunk of fs.createReadStream(file)) crc = zlib.crc32(chunk as Buffer, crc);
  return crc >>> 0;
}

/** The zip's size in bytes, before streaming it (Content-Length, the 4 GB limit). */
export function zipSize(entries: ZipEntry[]): number {
  return entries.reduce((n, e) => n + 30 + 46 + 2 * Buffer.byteLength(e.name) + e.size, 22);
}

/**
 * Stream a zip of stored files, one file at a time, so memory stays flat whatever the size. A file's CRC goes before its
 * bytes: a file in S3-compatible storage is fetched from there once (its CRC was noted when it was stored; else it is
 * fetched once to this disk, and its CRC noted for the next time); a file on this disk is read for its CRC, then for its
 * bytes. Bytes that don't match the CRC or the size written before them (a file changed meanwhile) end the zip with an
 * error, never a broken file inside it. Stays under 4 GB (no ZIP64): check `zipSize()` first.
 */
export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  async function* parts(): AsyncGenerator<Uint8Array> {
    const central: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
      const name = Buffer.from(e.name, "utf8");
      if (e.data) {
        const when = dosTime(Date.now());
        const crc = zlib.crc32(e.data);
        const head = localHeader(name, crc, e.data.length, when);
        yield head;
        yield name;
        yield e.data;
        central.push(centralHeader(name, crc, e.data.length, offset, when), name);
        offset += head.length + name.length + e.data.length;
        continue;
      }
      const stat = storedStat(e.rel);
      if (!stat) throw new Error(`ENOENT: no such file or directory, stat '${e.rel}'`);
      const when = dosTime(stat.mtimeMs);
      const known = knownCrc(e.rel, stat);
      // With no CRC noted: the file on this disk, or a copy of it fetched to this disk once.
      const local = known === null ? await localFile(e.rel) : null;
      try {
        const crc = local ? await fileCrc(local.path) : known!;
        if (local) noteCrc(e.rel, stat, crc);
        const head = localHeader(name, crc, stat.size, when);
        yield head;
        yield name;
        let size = 0;
        let check = 0;
        for await (const chunk of local ? fs.createReadStream(local.path) : streamStored(e.rel)) {
          size += (chunk as Buffer).length;
          check = zlib.crc32(chunk as Buffer, check);
          yield chunk as Buffer;
        }
        if (size !== stat.size || check >>> 0 !== crc) {
          // A CRC noted earlier that these bytes don't match is forgotten: the next zip works it out from the file.
          if (known !== null) forgetCrc(e.rel);
          throw new Error(`${e.name} changed while it was zipped`);
        }
        central.push(centralHeader(name, crc, stat.size, offset, when), name);
        offset += head.length + name.length + stat.size;
      } finally {
        local?.release();
      }
    }
    const cd = Buffer.concat(central);
    yield cd;
    yield endRecord(entries.length, cd.length, offset);
  }
  const it = parts();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() {
      await it.return(undefined);
    },
  });
}

/** The largest stored zip these writers make (no ZIP64). */
export const ZIP_MAX = 0xffffffff;

/**
 * Write a stored zip to `dest` from files that arrive one at a time (frames downloaded from a provider):
 * one file in memory at once, the central directory at the end. Throws (and removes `dest`) past 4 GB.
 * Returns the zip's size in bytes.
 */
export async function zipToFile(files: AsyncIterable<{ name: string; data: Buffer }>, dest: string): Promise<number> {
  const out = fs.openSync(dest, "w");
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  let size = 0;
  try {
    const when = dosTime(Date.now());
    for await (const f of files) {
      const name = Buffer.from(f.name, "utf8");
      const crc = zlib.crc32(f.data);
      const head = localHeader(name, crc, f.data.length, when);
      if (offset + head.length + name.length + f.data.length > ZIP_MAX) throw new Error("The frames add up to more than 4 GB — export a shorter part of the clip");
      fs.writeSync(out, head);
      fs.writeSync(out, name);
      fs.writeSync(out, f.data);
      central.push(centralHeader(name, crc, f.data.length, offset, when), name);
      offset += head.length + name.length + f.data.length;
      count++;
    }
    const cd = Buffer.concat(central);
    fs.writeSync(out, cd);
    fs.writeSync(out, endRecord(count, cd.length, offset));
    size = offset + cd.length + 22;
  } catch (e) {
    fs.closeSync(out);
    fs.rmSync(dest, { force: true });
    throw e;
  }
  fs.closeSync(out);
  return size;
}
