import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytesSha256, canon, filesDigest, KEY_CHANGES_FILE, KEYS_FILE, parseKeyChanges, parseKeys, parseRelease, RELEASE_FILE, SIGNATURE_FILE, textSha256, believe } from "./release.mjs";

/**
 * A release's code, held against its signed release.json: for a tag in a checkout, and for an unpacked archive. Plain
 * Node and git, no packages. The release script, the checks and an install that brings a release in read the same code.
 *
 * The rule for a tag v<version>, once the release.json it holds is one the install believes (its signature, by a key
 * it trusts):
 * - the tag's release.json is that text, and names that version;
 * - the tag's commit has one parent, the commit release.json names;
 * - the two differ in package.json, release.json and release.json.sig, and in nothing else;
 * - package.json has the fingerprint release.json names (packageSha256);
 * - the tag's files have the fingerprint release.json names (filesSha256).
 * For an unpacked archive there is no commit to look at: the last two hold all of it.
 */

/** @typedef {(args: string[], o?: { allowFail?: boolean }) => string} Git */

/** The files a release's commit may change. */
export const RELEASE_COMMIT_FILES = ["package.json", RELEASE_FILE, SIGNATURE_FILE];

/** The most of the files' bytes read from git at once. */
const BATCH_BYTES = 64 * 1024 * 1024;

/** What was worked out already, by git's own name for a file's bytes (the same name, the same bytes). */
const byBlob = /** @type {Map<string, string>} */ (new Map());

/**
 * The SHA-256 of each file of a commit (bytesSha256 of what git holds for it), by path. Read from git's own store, so
 * what a checkout did to line ends doesn't matter.
 * @returns {Map<string, string>}
 */
export function treeFiles(/** @type {string} */ root, /** @type {string} */ rev, /** @type {NodeJS.ProcessEnv} */ env = process.env) {
  const run = (/** @type {string[]} */ args, /** @type {Buffer | undefined} */ input, /** @type {number} */ maxBuffer) => execFileSync("git", args, { cwd: root, env, input, stdio: ["pipe", "pipe", "pipe"], maxBuffer });
  /** @type {{ file: string, blob: string, size: number }[]} */
  const entries = [];
  for (const line of run(["-c", "core.quotePath=false", "ls-tree", "-r", "-l", "-z", "--full-tree", rev], undefined, 256 * 1024 * 1024).toString("utf8").split("\0")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const [mode, type, blob, size] = line.slice(0, tab).split(/\s+/);
    // A folder of another repository (a submodule) holds no file of this one.
    if (type !== "blob" || mode === "160000") continue;
    entries.push({ file: line.slice(tab + 1), blob, size: Number(size) || 0 });
  }
  /** @type {Map<string, string>} */
  const out = new Map();
  let at = 0;
  while (at < entries.length) {
    // As many files as fit in one read; a file larger than that is read alone.
    let end = at;
    let bytes = 0;
    while (end < entries.length && (end === at || bytes + entries[end].size <= BATCH_BYTES)) bytes += entries[end++].size;
    const want = [...new Set(entries.slice(at, end).map((e) => e.blob).filter((b) => !byBlob.has(b)))];
    if (want.length) {
      const got = run(["cat-file", "--batch"], Buffer.from(`${want.join("\n")}\n`), bytes + want.length * 128 + 4096);
      let p = 0;
      for (const blob of want) {
        const nl = got.indexOf(10, p);
        const [sha, type, size] = got.subarray(p, nl).toString("utf8").split(" ");
        if (sha !== blob || type !== "blob") throw new Error(`git has no file ${blob}`);
        const from = nl + 1;
        const to = from + Number(size);
        byBlob.set(blob, bytesSha256(got.subarray(from, to)));
        p = to + 1;
      }
    }
    for (const e of entries.slice(at, end)) out.set(e.file, /** @type {string} */ (byBlob.get(e.blob)));
    at = end;
  }
  return out;
}

/** The fingerprint of a commit's files (filesDigest), with these files' texts in place of the commit's own. */
export function treeFilesSha256(/** @type {string} */ root, /** @type {string} */ rev, /** @type {Record<string, string>} */ instead = {}, /** @type {NodeJS.ProcessEnv} */ env = process.env) {
  const files = treeFiles(root, rev, env);
  for (const [file, text] of Object.entries(instead)) files.set(file, textSha256(text));
  return filesDigest(files);
}

/** The SHA-256 of each file in a folder, by its path from the folder with "/" (an unpacked archive). */
export function folderFiles(/** @type {string} */ dir) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const walk = (/** @type {string} */ at, /** @type {string} */ rel) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const file = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full, file);
      else if (entry.isSymbolicLink()) out.set(file, bytesSha256(Buffer.from(fs.readlinkSync(full), "utf8")));
      else if (entry.isFile()) out.set(file, bytesSha256(fs.readFileSync(full)));
    }
  };
  walk(dir, "");
  return out;
}

/**
 * What is wrong with a tag as the release its release.json describes: none when the tag's code is the code that
 * release.json signs. `believed` is the text of the release.json the install believes (from the answer that told of
 * the release); without it the tag's own release.json is read, and its signature is the caller's to check.
 * @returns {string[]}
 */
export function tagProblems(/** @type {string} */ root, /** @type {Git} */ git, /** @type {string} */ tag, /** @type {{ believed?: string, env?: NodeJS.ProcessEnv }} */ o = {}) {
  const own = git(["show", `${tag}:${RELEASE_FILE}`], { allowFail: true });
  const release = parseRelease(own);
  if (!release) return [`${tag} holds no release.json that reads.`];
  /** @type {string[]} */
  const out = [];
  if (o.believed !== undefined && canon(o.believed).trim() !== canon(own).trim()) out.push(`${tag}'s release.json isn't the one that was signed.`);
  if (tag !== `v${release.version}`) out.push(`${tag}'s release.json names ${release.version}.`);
  const commit = git(["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], { allowFail: true });
  const parents = git(["rev-list", "--parents", "-n", "1", commit || tag], { allowFail: true }).split(/\s+/).slice(1);
  if (!commit) return [...out, `${tag} names no commit.`];
  if (parents.length !== 1 || parents[0] !== release.commit) out.push(`${tag}'s commit doesn't come straight after ${release.commit.slice(0, 12)}, the commit its release.json names.`);
  const changed = git(["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", release.commit, commit], { allowFail: true }).split("\n").map((l) => l.trim()).filter(Boolean);
  const more = changed.filter((f) => !RELEASE_COMMIT_FILES.includes(f));
  if (more.length || !changed.length) out.push(more.length ? `${tag} changes more than the release's own files: ${more.slice(0, 3).join(", ")}${more.length > 3 ? ", …" : ""}.` : `${tag} can't be compared with ${release.commit.slice(0, 12)}.`);
  let files;
  try {
    files = treeFiles(root, commit, o.env);
  } catch {
    return [...out, `${tag}'s files can't be read.`];
  }
  if (files.get("package.json") !== release.packageSha256) out.push(`${tag}'s package.json isn't the one its release.json names.`);
  if (filesDigest(files) !== release.filesSha256) out.push(`${tag}'s files aren't the ones its release.json names.`);
  return out;
}

/**
 * The same for an unpacked archive of a release: its files against the release.json it holds. `believed` as for a tag.
 * @returns {string[]}
 */
export function folderProblems(/** @type {string} */ dir, /** @type {{ believed?: string }} */ o = {}) {
  let own;
  try {
    own = fs.readFileSync(path.join(dir, RELEASE_FILE), "utf8");
  } catch {
    own = "";
  }
  const release = parseRelease(own);
  if (!release) return ["The folder holds no release.json that reads."];
  /** @type {string[]} */
  const out = [];
  if (o.believed !== undefined && canon(o.believed).trim() !== canon(own).trim()) out.push("The folder's release.json isn't the one that was signed.");
  const files = folderFiles(dir);
  if (files.get("package.json") !== release.packageSha256) out.push("The folder's package.json isn't the one its release.json names.");
  if (filesDigest(files) !== release.filesSha256) out.push("The folder's files aren't the ones its release.json names.");
  return out;
}

const keyChangesOf = (/** @type {string} */ text) => {
  try {
    return parseKeyChanges(text ? JSON.parse(text) : []) ?? [];
  } catch {
    return [];
  }
};

/** Whether a commit is `tip`, or came before it. */
const cameBefore = (/** @type {Git} */ git, /** @type {string} */ commit, /** @type {string} */ tip) => git(["rev-list", "--count", `${tip}..${commit}`], { allowFail: true }) === "0";

/**
 * What is wrong with a tag as a signed release of a history: none when it is one. `on` is a commit of the history
 * that is trusted (the branch's newest, or the checked-out commit): the tag's commit must be that commit or one
 * before it. Then the tag's own list of keys is one that history held, so it says who may have signed: the tag's
 * release.json must be signed by one of those keys, and the tag's code must be the code it signs (tagProblems).
 *
 * A tag anyone put on other code, whatever it is named and whatever keys and signature it brings, is not one.
 * @returns {string[]}
 */
export function releaseTagProblems(/** @type {string} */ root, /** @type {Git} */ git, /** @type {string} */ tag, /** @type {{ on: string, env?: NodeJS.ProcessEnv }} */ o) {
  const commit = git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { allowFail: true });
  if (!commit) return [`${tag} names no commit.`];
  const tip = git(["rev-parse", "--verify", "--quiet", `${o.on}^{commit}`], { allowFail: true });
  if (!tip || !cameBefore(git, commit, tip)) return [`${tag} isn't on a commit of this history.`];
  const shown = git(["show", `${commit}:${RELEASE_FILE}`], { allowFail: true });
  if (!parseRelease(shown)) return [`${tag} holds no release.json that reads.`];
  // git's answer comes without the file's last line end.
  const text = `${shown}\n`;
  const signature = git(["show", `${commit}:${SIGNATURE_FILE}`], { allowFail: true });
  const keys = parseKeys(git(["show", `${commit}:${KEYS_FILE}`], { allowFail: true })).map((k) => k.key);
  const own = keyChangesOf(git(["show", `${commit}:${KEY_CHANGES_FILE}`], { allowFail: true }));
  /** @type {string[]} */
  const problems = [];
  if (!signature || !believe({ release: text, signature, keys: own }, { keys, own })) problems.push(`${tag}'s release.json isn't signed by a key that ${tag} trusts.`);
  problems.push(...tagProblems(root, git, tag, { believed: text, env: o.env }));
  return problems;
}

/**
 * This checkout's own release, held against the keys that were trusted when it was made: the keys and the key changes
 * of its own tag, not today's (a key replaced since then signed it rightly). None when there is no release yet, or
 * when it checks.
 *
 * With `needTag` (a checkout with every tag) a release.json whose tag isn't here is a problem; without it the check is
 * left to a checkout that has the tags.
 * @returns {{ version: string | null, checked: boolean, problems: string[] }}
 */
export function ownReleaseProblems(/** @type {string} */ root, /** @type {Git} */ git, /** @type {{ needTag?: boolean, env?: NodeJS.ProcessEnv }} */ o = {}) {
  let text = null;
  try {
    text = fs.readFileSync(path.join(root, RELEASE_FILE), "utf8");
  } catch {
    // No release yet.
  }
  if (text === null) return { version: null, checked: true, problems: [] };
  const release = parseRelease(text);
  if (!release) return { version: null, checked: true, problems: ["release.json doesn't read as a release."] };
  let signature = "";
  try {
    signature = fs.readFileSync(path.join(root, SIGNATURE_FILE), "utf8");
  } catch {
    return { version: release.version, checked: true, problems: ["release.json has no release.json.sig beside it."] };
  }
  const tag = `v${release.version}`;
  if (!git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], { allowFail: true })) {
    return { version: release.version, checked: false, problems: o.needTag ? [`release.json names ${release.version}, and the tag ${tag} isn't here.`] : [] };
  }
  const keys = parseKeys(git(["show", `${tag}:${KEYS_FILE}`], { allowFail: true })).map((k) => k.key);
  const own = keyChangesOf(git(["show", `${tag}:${KEY_CHANGES_FILE}`], { allowFail: true }));
  /** @type {string[]} */
  const problems = [];
  if (!believe({ release: text, signature, keys: own }, { keys, own })) problems.push(`release.json isn't signed by a key that ${tag} trusts.`);
  problems.push(...tagProblems(root, git, tag, { believed: text, env: o.env }));
  return { version: release.version, checked: true, problems };
}
