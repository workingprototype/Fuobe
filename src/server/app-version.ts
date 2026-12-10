import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isVersion, KEY_CHANGES_FILE, KEYS_FILE, parseKeyChanges, parseKeys, RELEASE_FILE, SIGNATURE_FILE, type KeyChange, type SignedRelease } from "../../scripts/lib/release.mjs";

/**
 * What this install is: its version (package.json), its commit, whether its files differ from that commit, the release
 * it was built from (release.json and its signature) and the keys it trusts for releases (release-keys.pub). Read from
 * the install's own folder, or from FUOBE_RELEASE_DIR when that is set. The files only change with an update, so each
 * is kept for a short while.
 */

const KEEP_MS = 30_000;

/** The folder the install's release files are read from. */
export const releaseDir = (): string => path.resolve(/*turbopackIgnore: true*/ process.env.FUOBE_RELEASE_DIR?.trim() || process.cwd());

declare global {
  var __fuobeAppFiles: Map<string, { at: number; text: string | null }> | undefined;
}

function read(file: string, now = Date.now()): string | null {
  const kept = (globalThis.__fuobeAppFiles ??= new Map());
  const hit = kept.get(file);
  if (hit && now - hit.at < KEEP_MS) return hit.text;
  let text: string | null = null;
  try {
    text = fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8");
  } catch {
    text = null;
  }
  kept.set(file, { at: now, text });
  return text;
}

/** Tests: read every file again. */
export const forgetAppFiles = (): void => globalThis.__fuobeAppFiles?.clear();

/** This install's version: package.json's, or 0.0.0 when it can't be read. */
export function appVersion(): string {
  for (const dir of new Set([releaseDir(), process.cwd()])) {
    const text = read(path.join(/*turbopackIgnore: true*/ dir, "package.json"));
    if (text === null) continue;
    try {
      const v = (JSON.parse(text) as { version?: unknown }).version;
      if (isVersion(v)) return v as string;
    } catch {
      // Not a package.json: the next folder.
    }
  }
  return "0.0.0";
}

const SHA = /^[0-9a-f]{40}$/;

/** The commit a .git folder (or a worktree's .git file) is on. */
function gitHead(dir: string): string | null {
  try {
    let git = path.join(/*turbopackIgnore: true*/ dir, ".git");
    if (fs.statSync(git).isFile()) {
      const to = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, "utf8"))?.[1]?.trim();
      if (!to) return null;
      git = path.resolve(dir, to);
    }
    const head = fs.readFileSync(path.join(git, "HEAD"), "utf8").trim();
    if (SHA.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1]?.trim();
    if (!ref || ref.includes("..")) return null;
    // A worktree keeps its branches in the main checkout's folder.
    let common = git;
    try {
      common = path.resolve(git, fs.readFileSync(path.join(git, "commondir"), "utf8").trim());
    } catch {
      // Not a worktree.
    }
    for (const base of new Set([git, common])) {
      try {
        const sha = fs.readFileSync(path.join(base, ref), "utf8").trim();
        if (SHA.test(sha)) return sha;
      } catch {
        // Packed, or in the other folder.
      }
    }
    const packed = fs.readFileSync(path.join(common, "packed-refs"), "utf8");
    return packed.split("\n").map((l) => l.trim().split(" ")).find(([sha, name]) => name === ref && SHA.test(sha))?.[0] ?? null;
  } catch {
    return null;
  }
}

declare global {
  var __fuobeAppCommit: { at: number; commit: string | null } | undefined;
}

/**
 * The commit this install runs: its checkout's, or the build's own (next.config.ts NEXT_PUBLIC_FUOBE_BUILD) for an
 * install with no checkout. Null when neither says.
 */
export function appCommit(now = Date.now()): string | null {
  const kept = globalThis.__fuobeAppCommit;
  if (kept && now - kept.at < KEEP_MS) return kept.commit;
  const build = process.env.NEXT_PUBLIC_FUOBE_BUILD ?? "";
  const commit = gitHead(process.cwd()) ?? (/^[0-9a-f]{7,40}$/.test(build) ? build : null);
  globalThis.__fuobeAppCommit = { at: now, commit };
  return commit;
}

/**
 * Whether tracked files differ from the commit. False when git can't say (no checkout, no git). It only reads: git is
 * told to take no lock, so a git command the person runs at the same moment is never in its way.
 */
export function treeChanged(dir: string = process.cwd()): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile("git", ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"], { cwd: dir, timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(!error && stdout.trim().length > 0));
    } catch {
      resolve(false);
    }
  });
}

/** The keys in this install's own release-keys.pub: the list after the changes its own files hold. */
export function ownReleaseKeys(): string[] {
  return parseKeys(read(path.join(/*turbopackIgnore: true*/ releaseDir(), KEYS_FILE))).map((k) => k.key);
}

/** The changes of the trusted keys this install's own files hold (release-keys.changes.json), oldest first. */
export function ownKeyChanges(): KeyChange[] {
  const text = read(path.join(/*turbopackIgnore: true*/ releaseDir(), KEY_CHANGES_FILE));
  if (text === null) return [];
  try {
    return parseKeyChanges(JSON.parse(text)) ?? [];
  } catch {
    return [];
  }
}

/** The release this install was built from, as its files hold it: null before the first release. */
export function ownRelease(): SignedRelease | null {
  const dir = releaseDir();
  const release = read(path.join(/*turbopackIgnore: true*/ dir, RELEASE_FILE));
  const signature = read(path.join(/*turbopackIgnore: true*/ dir, SIGNATURE_FILE));
  if (!release || !signature) return null;
  const keys = ownKeyChanges();
  return { release, signature: signature.trim(), ...(keys.length > 0 && { keys }) };
}
