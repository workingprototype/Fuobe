import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import type { MediaKind } from "@/lib/catalog/types";
import type { V1Fingerprint } from "@/lib/link-v1";
import { db } from "./db";
import { absolutePath } from "./storage";

/**
 * Stored files by their fingerprint (the SHA-256 of their bytes, and their size), so a linked app asks which files an
 * account already has before it sends them (`POST /api/v1/uploads/check`). Only ever the account's own files: its
 * uploads and its finished runs' results, never one that is held back, never anyone else's.
 *
 * A file sent through the linked apps' API is fingerprinted as it arrives. Any other is fingerprinted the first time a
 * file of exactly its size is asked about, and the answer is kept (`file_fingerprints`, by asset).
 */

declare global {
  var __fuobeFingerprintSweep: number | undefined;
  /** The files being read for their fingerprint now, by asset: a second ask for one waits for the same read. */
  var __fuobeFingerprintReads: Map<string, Promise<string | null>> | undefined;
  /** Each account's reads, one after another: the last one asked for, and how many haven't finished. */
  var __fuobeFingerprintLines: Map<string, { last: Promise<unknown>; waiting: number }> | undefined;
}

const SWEEP_MS = 60 * 60_000;

/** Keep a stored file's fingerprint. Fingerprints of files that are gone leave with the next one kept, once an hour. */
export function noteFingerprint(assetId: string, sha256: string, size: number, now = Date.now()): void {
  db().prepare("INSERT INTO file_fingerprints (asset_id, sha256, size) VALUES (?, ?, ?) ON CONFLICT (asset_id) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size").run(assetId, sha256, size);
  if (now - (globalThis.__fuobeFingerprintSweep ?? 0) < SWEEP_MS) return;
  globalThis.__fuobeFingerprintSweep = now;
  db().prepare("DELETE FROM file_fingerprints WHERE asset_id NOT IN (SELECT id FROM assets)").run();
}

/** A file's SHA-256, read as a stream (never whole in memory). Null when it can't be read. */
function hashFile(abs: string): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = crypto.createHash("sha256");
    let sha: string | null = null;
    // Answered once the file is closed, so the next file is opened only after this one is let go.
    fs.createReadStream(abs)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", () => resolve(null))
      .on("end", () => (sha = hash.digest("hex")))
      .on("close", () => resolve(sha));
  });
}

/** A stored file a fingerprint names. */
export interface KnownFile {
  /** Its address on this Fuobe's own pages (`/api/files/…`). */
  url: string;
  kind: MediaKind;
  contentType: string;
  size: number;
}

interface Candidate {
  id: string;
  rel_path: string;
  kind: MediaKind;
  content_type: string;
  size: number;
  sha256: string | null;
}

/** The most files one check reads to fingerprint them, and the most bytes: the rest are simply sent again. */
const MAX_HASHED = 16;
const MAX_HASHED_BYTES = 2 * 1024 ** 3;
/** Files of one size looked at for one fingerprint. */
const MAX_SAME_SIZE = 20;
/** The most reads one account has waiting: a check that comes on top of them reads no file more. */
const MAX_WAITING = 32;

/**
 * A stored file's fingerprint, read from its bytes: each file once however many checks ask for it at the same moment,
 * and one file at a time for one account. Kept only while the file is as it was read (its size is asked again with the
 * fingerprint). Null when it can't be read; undefined when the account has too many reads waiting already.
 */
function readFingerprint(accountId: string, c: Candidate, abs: string): Promise<string | null> | undefined {
  const reads = (globalThis.__fuobeFingerprintReads ??= new Map());
  const going = reads.get(c.id);
  if (going) return going;
  const lines = (globalThis.__fuobeFingerprintLines ??= new Map());
  const line = lines.get(accountId) ?? { last: Promise.resolve(), waiting: 0 };
  if (line.waiting >= MAX_WAITING) return undefined;
  const read = line.last.then(async () => {
    try {
      const sha = await hashFile(abs);
      if (sha && fs.statSync(abs, { throwIfNoEntry: false })?.size === c.size) noteFingerprint(c.id, sha, c.size);
      return sha;
    } catch {
      return null;
    } finally {
      reads.delete(c.id);
      if (--line.waiting <= 0) lines.delete(accountId);
    }
  });
  line.last = read;
  line.waiting++;
  lines.set(accountId, line);
  reads.set(c.id, read);
  return read;
}

/**
 * The account's files of one size, newest first (account, size, how many). `from` names the index it reads them
 * from: the files of that size and account, already in order, however many files the account has. Without it the
 * database may walk every file of the account, newest first, to find the few of that size.
 */
export const knownFilesSql = (from = "INDEXED BY assets_size_account_at") =>
  `SELECT a.id, a.rel_path, a.kind, a.content_type, a.size, f.sha256
   FROM assets a ${from}
   LEFT JOIN file_fingerprints f ON f.asset_id = a.id AND f.size = a.size
   LEFT JOIN generations g ON g.id = a.generation_id
   WHERE a.account_id = ? AND a.size = ? AND a.held = 0 AND (a.source = 'upload' OR (a.source = 'generation' AND g.status = 'succeeded'))
   ORDER BY a.created_at DESC LIMIT ?`;

/** The read above, or the same read left to the database when the index couldn't be made on this install. */
function knownSelect() {
  try {
    return db().prepare(knownFilesSql());
  } catch {
    return db().prepare(knownFilesSql(""));
  }
}

/**
 * For each fingerprint, the account's stored file with those bytes, or null: in the order asked. A file is the
 * account's upload or a result of one of its finished runs, still on disk, and not held back.
 */
export async function knownFiles(accountId: string, wanted: readonly V1Fingerprint[]): Promise<(KnownFile | null)[]> {
  const select = knownSelect();
  const kept = db().prepare("SELECT sha256 FROM file_fingerprints WHERE asset_id = ? AND size = ?").pluck();
  let hashed = 0;
  let hashedBytes = 0;
  const bySize = new Map<number, Candidate[]>();
  const out: (KnownFile | null)[] = [];
  for (const w of wanted) {
    let rows = bySize.get(w.size);
    if (!rows) {
      rows = select.all(accountId, w.size, MAX_SAME_SIZE) as Candidate[];
      bySize.set(w.size, rows);
    }
    let found: KnownFile | null = null;
    for (const c of rows) {
      let abs: string;
      try {
        abs = absolutePath(c.rel_path);
      } catch {
        continue;
      }
      // Another check may have fingerprinted it since this one read its rows.
      if (!c.sha256) c.sha256 = (kept.get(c.id, c.size) as string | undefined) ?? null;
      if (!c.sha256) {
        if (hashed >= MAX_HASHED || hashedBytes + c.size > MAX_HASHED_BYTES) continue;
        const read = readFingerprint(accountId, c, abs);
        if (!read) continue;
        hashed++;
        hashedBytes += c.size;
        const sha = await read;
        if (!sha) continue;
        c.sha256 = sha;
      }
      if (c.sha256 !== w.sha256 || !fs.existsSync(abs)) continue;
      found = { url: `/api/files/${c.rel_path.replace(/\\/g, "/")}`, kind: c.kind, contentType: c.content_type, size: c.size };
      break;
    }
    out.push(found);
  }
  return out;
}
