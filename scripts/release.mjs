#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareVersions,
  isVersion,
  KEY_CHANGES_FILE,
  KEYS_FILE,
  newKeyPair,
  nextVersion,
  NOTES_MAX,
  NOTES_MIN,
  parseKeyChanges,
  parseKeys,
  parseRelease,
  privateKeyOf,
  publicKeyOf,
  RELEASE_FILE,
  releaseProblems,
  releaseText,
  SIGNATURE_FILE,
  signText,
  textSha256,
  trustedAfter,
  verifyRelease,
} from "./lib/release.mjs";

/**
 * Makes a release of Fuobe from the commit that is checked out (.github/workflows/release.yml runs it; plain Node, no
 * packages):
 *
 *   node scripts/release.mjs --version 1.2.0 --notes "First line | Second line | Third line"
 *
 * It sets package.json's version, writes release.json and its signature (release.json.sig), commits the three files,
 * tags the commit v<version>, pushes the commit and the tag, and makes the GitHub release with the same lines.
 *
 *   --version <x.y.z | next>   the version; "next" is the last release's with its last number one higher
 *   --notes "a | b | c"        what's new, three to six lines; without it, the lines of release-notes.txt
 *   --database <auto|yes|no>   whether it changes the database (auto: read from the changes since the last release)
 *   --min-from <x.y.z>         the oldest version that may update straight to it (the last release's, when not given)
 *   --dry-run                  everything except the commit, the tag and the release; changes no file here
 *   --scheduled                a run on a timer: version "next", and it ends quietly when there is nothing new to say
 *
 * The signing key is read from the environment (FUOBE_RELEASE_KEY) and is never printed. A dry run signs with a key it
 * makes for itself and forgets.
 */

/** A stop the person reads as it is. `quiet`: nothing is wrong, there is just nothing to do. */
export class Stop extends Error {
  constructor(/** @type {string} */ message, quiet = false) {
    super(message);
    this.quiet = quiet;
  }
}

/** The workflow whose jobs must have passed on the commit, and the jobs that must be among them. */
export const CHECKS_WORKFLOW = "deploy.yml";
export const NEEDED_JOBS = ["build", "test", "old-apps"];
/** The job that sends the build to a server: not one of the checks. */
const NOT_A_CHECK = /^deploy\b/;

const DB_CHANGE = /\b(CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)|ALTER\s+TABLE|DROP\s+(TABLE|INDEX))\b/i;

/** @typedef {(args: string[], o?: { allowFail?: boolean }) => string} Git */

/** git in a folder: what it printed, trimmed. With allowFail, "" when it fails. */
export function gitIn(/** @type {string} */ root, /** @type {NodeJS.ProcessEnv} */ env = process.env) {
  return /** @type {Git} */ (
    (args, o = {}) => {
      try {
        return execFileSync("git", args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
      } catch (e) {
        if (o.allowFail) return "";
        throw new Stop(`git ${args[0]} didn't work: ${String(/** @type {{ stderr?: string }} */ (e).stderr || /** @type {Error} */ (e).message).trim().split("\n")[0]}`);
      }
    }
  );
}

/** What's new as lines: from "a | b | c" or a text with one on each line. */
export function notesOf(/** @type {string} */ text) {
  return text
    .split(/\r?\n|\|/)
    .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** package.json's text with another version: only that line changes. */
export function withVersion(/** @type {string} */ text, /** @type {string} */ version) {
  let done = false;
  const out = text.replace(/^(\s*"version"\s*:\s*")[^"]*(")/m, (_, a, b) => {
    done = true;
    return `${a}${version}${b}`;
  });
  if (!done) throw new Stop("package.json has no version line.");
  return out;
}

/** Whether the jobs of a run are all it takes: every needed job is there, and every check among them passed. */
export function greenJobs(/** @type {{ name: string, conclusion: string | null }[]} */ jobs) {
  const checks = jobs.filter((j) => !NOT_A_CHECK.test(j.name));
  const missing = NEEDED_JOBS.filter((n) => !checks.some((j) => j.name === n || j.name.startsWith(`${n} `) || j.name.startsWith(`${n}(`)));
  if (missing.length) return { green: false, why: `no ${missing.join(", ")} job ran on this commit` };
  const red = checks.filter((j) => j.conclusion !== "success" && j.conclusion !== "skipped");
  return red.length ? { green: false, why: `${red.map((j) => j.name).join(", ")} didn't pass` } : { green: true, why: "" };
}

/** The last release in a checkout: its release.json, when there is one that reads. */
function lastRelease(/** @type {string} */ root) {
  try {
    return parseRelease(fs.readFileSync(path.join(root, RELEASE_FILE), "utf8"));
  } catch {
    return null;
  }
}

const readText = (/** @type {string} */ file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Whether the changes between two commits touch the database's tables. */
export function changesDatabase(/** @type {Git} */ git, /** @type {string} */ from, /** @type {string} */ to) {
  const diff = git(["diff", "-U0", "--no-color", from, to, "--", "src"]);
  return diff.split("\n").some((l) => /^[+-](?![+-])/.test(l) && DB_CHANGE.test(l));
}

/**
 * The trusted keys of a checkout, checked against the last release's: a list that changed since then needs a signed
 * change that an install on the last release follows. Returns the keys and the changes.
 */
export function trustedKeys(/** @type {string} */ root, /** @type {Git} */ git, /** @type {string | null} */ lastTag) {
  const keys = parseKeys(readText(path.join(root, KEYS_FILE))).map((k) => k.key);
  const changesText = readText(path.join(root, KEY_CHANGES_FILE));
  let changes;
  try {
    changes = parseKeyChanges(changesText === null ? [] : JSON.parse(changesText));
  } catch {
    changes = null;
  }
  if (!changes) throw new Stop(`${KEY_CHANGES_FILE} can't be read.`);
  if (!lastTag) {
    if (changes.length) throw new Stop(`${KEY_CHANGES_FILE} holds a change, and there is no release before this one to change from.`);
    return { keys, changes };
  }
  const before = parseKeys(git(["show", `${lastTag}:${KEYS_FILE}`], { allowFail: true })).map((k) => k.key);
  let had = 0;
  try {
    had = (parseKeyChanges(JSON.parse(git(["show", `${lastTag}:${KEY_CHANGES_FILE}`], { allowFail: true }) || "[]")) ?? []).length;
  } catch {
    had = 0;
  }
  const after = trustedAfter(before, had, changes);
  const same = after.length === keys.length && after.every((k) => keys.includes(k));
  if (!same) {
    throw new Stop(`The keys in ${KEYS_FILE} changed since ${lastTag} with no signed change. Sign the new list with a key ${lastTag} trusts: node scripts/release-keys.mjs change --key <file>`);
  }
  return { keys, changes };
}

/**
 * Everything a release holds, worked out from the checkout and what was asked. Changes nothing.
 * @param {{ root: string, git: Git, version: string, notes?: string, database?: string, minFrom?: string, scheduled?: boolean, now?: Date, nodeVersion?: string }} o
 */
export function planRelease(o) {
  const { root, git } = o;
  const commit = git(["rev-parse", "--verify", "HEAD"]);
  if (git(["status", "--porcelain", "--untracked-files=no"])) throw new Stop("Tracked files differ from the commit. A release is made from a clean checkout.");
  const last = lastRelease(root);
  const lastTag = last && git(["rev-parse", "--verify", "--quiet", `refs/tags/v${last.version}`], { allowFail: true }) ? `v${last.version}` : null;
  if (last && !lastTag) throw new Stop(`release.json names ${last.version}, and the tag v${last.version} isn't here. Fetch the tags first.`);

  const version = o.version === "next" ? (last ? nextVersion(last.version) : "") : o.version;
  if (!version) throw new Stop("There is no release yet: give the first one its version.");
  if (!isVersion(version)) throw new Stop("The version is three numbers, such as 1.2.0.");
  if (last && compareVersions(version, last.version) <= 0) throw new Stop(`${version} isn't newer than the last release, ${last.version}.`);
  if (lastTag && git(["rev-parse", `${lastTag}^{commit}`]) === commit) throw new Stop(`Nothing changed since ${last?.version}.`, true);

  const fromFile = readText(path.join(root, "release-notes.txt"));
  const notes = notesOf(o.notes?.trim() ? o.notes : (fromFile ?? ""));
  if (o.scheduled && (!notes.length || (last && notes.join("\n") === last.notes.join("\n")))) throw new Stop("release-notes.txt has nothing new since the last release.", true);
  if (notes.length < NOTES_MIN || notes.length > NOTES_MAX) throw new Stop(`What's new is ${NOTES_MIN} to ${NOTES_MAX} lines: ${notes.length} given. Give them with --notes "a | b | c", or in release-notes.txt.`);

  const asked = (o.database ?? "auto").toLowerCase();
  if (!["auto", "yes", "no"].includes(asked)) throw new Stop("--database is auto, yes or no.");
  const database = asked === "auto" ? !!lastTag && changesDatabase(git, lastTag, commit) : asked === "yes";

  const minFrom = o.minFrom?.trim() || last?.minFrom || version;
  const pkgText = readText(path.join(root, "package.json"));
  if (pkgText === null) throw new Stop("package.json isn't here.");
  const pnpm = /"packageManager"\s*:\s*"pnpm@(\d+\.\d+\.\d+)/.exec(pkgText)?.[1];
  if (!pnpm) throw new Stop("package.json names no pnpm version (packageManager).");
  const packageText = withVersion(pkgText, version);
  const node = `${(o.nodeVersion ?? process.versions.node).split(".")[0]}.0.0`;
  const date = `${(o.now ?? new Date()).toISOString().slice(0, 19)}Z`;
  const release = { version, commit, date, node, pnpm, database, notes, minFrom, packageSha256: textSha256(packageText) };
  const problems = releaseProblems(release);
  if (problems.length) throw new Stop(problems.join(" "));
  const { keys, changes } = trustedKeys(root, git, lastTag);
  return { release, text: releaseText(release), packageText, keys, changes, last, tag: `v${version}` };
}

/** The signature of a release's text by the key in `secret`, which must be one of the trusted keys. Never prints the key. */
export function signRelease(/** @type {string} */ text, /** @type {string | undefined} */ secret, /** @type {string[]} */ keys) {
  if (!keys.length) throw new Stop(`${KEYS_FILE} holds no key yet, so no install would believe this release. Make the keys first: node scripts/release-keys.mjs new <a folder outside the repository>`);
  if (!secret?.trim()) throw new Stop("The release key isn't set. Add it as the secret FUOBE_RELEASE_KEY, then run this again.");
  let key;
  try {
    key = privateKeyOf(secret);
  } catch {
    throw new Stop("The release key can't be read: FUOBE_RELEASE_KEY holds something else.");
  }
  if (!keys.includes(publicKeyOf(key))) throw new Stop(`The release key isn't one of the keys in ${KEYS_FILE}.`);
  const signature = signText(text, key);
  if (!verifyRelease({ release: text, signature }, keys)) throw new Stop("The signature doesn't check against the trusted keys.");
  return signature;
}

/** The GitHub release's text: the lines of what's new. */
export const releaseBody = (/** @type {string[]} */ notes) => `${notes.map((n) => `- ${n}`).join("\n")}\n`;

/**
 * What a release needs of GitHub. Each call goes through the gh program with the workflow's own token.
 * @typedef {object} GitHub
 * @property {(sha: string) => { green: boolean, why: string }} checks Whether the commit's checks passed.
 * @property {(tag: string) => boolean} hasRelease
 * @property {(tag: string, title: string, bodyFile: string) => void} release
 */

/** GitHub through gh, for the repository the workflow runs in. */
export function ghHub(/** @type {string} */ repo, /** @type {string} */ root) {
  const gh = (/** @type {string[]} */ args) => execFileSync("gh", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  /** @type {GitHub} */
  const hub = {
    checks(sha) {
      try {
        const runs = JSON.parse(gh(["api", `repos/${repo}/actions/workflows/${CHECKS_WORKFLOW}/runs?head_sha=${sha}&event=push&per_page=20`])).workflow_runs ?? [];
        const run = runs.find((/** @type {{ status: string }} */ r) => r.status === "completed");
        if (!run) return { green: false, why: runs.length ? "its checks are still running" : "no checks ran on this commit" };
        const jobs = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`])).jobs ?? [];
        return greenJobs(jobs);
      } catch {
        return { green: false, why: "GitHub didn't say how its checks went" };
      }
    },
    hasRelease(tag) {
      try {
        gh(["release", "view", tag, "--repo", repo, "--json", "tagName"]);
        return true;
      } catch {
        return false;
      }
    },
    release(tag, title, bodyFile) {
      gh(["release", "create", tag, "--repo", repo, "--title", title, "--notes-file", bodyFile, "--verify-tag"]);
    },
  };
  return hub;
}

/**
 * Make the release, or with `dryRun` everything except the commit, the tag and the release.
 * @param {{ root: string, version: string, notes?: string, database?: string, minFrom?: string, scheduled?: boolean, dryRun?: boolean, secret?: string, hub: GitHub, branch?: string, remote?: string, now?: Date, nodeVersion?: string, env?: NodeJS.ProcessEnv, say?: (line: string) => void, tmp?: string }} o
 */
export function release(o) {
  const say = o.say ?? ((line) => console.log(line));
  const git = gitIn(o.root, o.env);
  const remote = o.remote ?? "origin";
  const branch = o.branch ?? "main";
  const wouldStop = [];
  /** In a dry run a stop is written down and the run goes on; a real run ends there. */
  const need = (/** @type {() => void} */ check) => {
    try {
      check();
    } catch (e) {
      if (!(e instanceof Stop) || !o.dryRun || e.quiet) throw e;
      wouldStop.push(e.message);
    }
  };

  // A release that got as far as its tag and then stopped: only the GitHub release is left to make.
  const asked = o.version !== "next" && isVersion(o.version) ? `v${o.version}` : null;
  if (asked && !o.dryRun && git(["ls-remote", "--tags", remote, `refs/tags/${asked}`], { allowFail: true })) {
    if (o.hub.hasRelease(asked)) throw new Stop(`${o.version} is already released.`, true);
    git(["fetch", "--quiet", remote, `refs/tags/${asked}:refs/tags/${asked}`]);
    const tagged = parseRelease(git(["show", `${asked}:${RELEASE_FILE}`], { allowFail: true }));
    if (tagged?.version !== o.version) throw new Stop(`The tag ${asked} is there and holds no release.json for ${o.version}.`);
    const body = path.join(o.tmp ?? o.root, `.release-notes-${process.pid}.md`);
    fs.writeFileSync(body, releaseBody(tagged.notes));
    try {
      o.hub.release(asked, `Fuobe ${o.version}`, body);
    } finally {
      fs.rmSync(body, { force: true });
    }
    say(`${asked} was tagged before: its GitHub release is made now.`);
    return { release: tagged, tag: asked, dryRun: false, wouldStop };
  }

  const plan = planRelease({ root: o.root, git, version: o.version, notes: o.notes, database: o.database, minFrom: o.minFrom, scheduled: o.scheduled, now: o.now, nodeVersion: o.nodeVersion });
  const { tag } = plan;
  if (git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], { allowFail: true })) throw new Stop(`The tag ${tag} is already here.`);

  need(() => {
    const tip = git(["ls-remote", remote, `refs/heads/${branch}`], { allowFail: true }).split(/\s+/)[0];
    if (tip !== plan.release.commit) throw new Stop(`This commit isn't the newest of ${branch}. A release is made from the newest commit of ${branch}: run it again there.`);
  });
  need(() => {
    const c = o.hub.checks(plan.release.commit);
    if (!c.green) throw new Stop(`The checks of ${plan.release.commit.slice(0, 12)} aren't green (${c.why}). A release is made from a commit whose checks passed.`);
  });

  let signature = "";
  if (o.dryRun) {
    // A key made for this run and forgotten with it: the signing and the check run as they do for a release.
    need(() => {
      if (!plan.keys.length) throw new Stop(`${KEYS_FILE} holds no key yet, so no install would believe a release. Make the keys first: node scripts/release-keys.mjs new <a folder outside the repository>`);
    });
    const own = newKeyPair();
    signature = signRelease(plan.text, own.secret, [own.key]);
  } else {
    signature = signRelease(plan.text, o.secret, plan.keys);
  }

  say(`Fuobe ${plan.release.version}, from ${plan.release.commit.slice(0, 12)}`);
  say(plan.text.trimEnd());

  if (o.dryRun) {
    for (const line of wouldStop) say(`A release would stop here: ${line}`);
    say("Dry run: signed with a key made for this run. Nothing was committed, tagged or released.");
    return { release: plan.release, tag, dryRun: true, wouldStop, text: plan.text, signature };
  }

  fs.writeFileSync(path.join(o.root, "package.json"), plan.packageText);
  fs.writeFileSync(path.join(o.root, RELEASE_FILE), plan.text);
  fs.writeFileSync(path.join(o.root, SIGNATURE_FILE), `${signature}\n`);
  git(["add", "--", "package.json", RELEASE_FILE, SIGNATURE_FILE]);
  git(["commit", "--quiet", "-m", `Release ${plan.release.version}`]);
  git(["tag", "-a", tag, "-m", `Fuobe ${plan.release.version}`]);
  try {
    git(["push", "--quiet", "--atomic", remote, `HEAD:refs/heads/${branch}`, `refs/tags/${tag}`]);
  } catch (e) {
    // Nothing reached the remote: take the commit and the tag back, so a second run starts clean.
    git(["tag", "-d", tag], { allowFail: true });
    git(["reset", "--quiet", "--hard", plan.release.commit], { allowFail: true });
    throw new Stop(`The release commit couldn't be pushed to ${branch} (${/** @type {Error} */ (e).message}). Nothing was released.`);
  }
  const body = path.join(o.tmp ?? o.root, `.release-notes-${process.pid}.md`);
  fs.writeFileSync(body, releaseBody(plan.release.notes));
  try {
    o.hub.release(tag, `Fuobe ${plan.release.version}`, body);
  } catch {
    throw new Stop(`${tag} is tagged and pushed, and its GitHub release couldn't be made. Run this again with the same version to make it.`);
  } finally {
    fs.rmSync(body, { force: true });
  }
  say(`Released ${tag}.`);
  return { release: plan.release, tag, dryRun: false, wouldStop, text: plan.text, signature };
}

/** The options of a command line. */
export function parseArgs(/** @type {string[]} */ argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {};
  const flags = new Set(["dry-run", "scheduled"]);
  const values = new Set(["version", "notes", "database", "min-from"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Stop(`Unknown word: ${a}`);
    const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
    if (flags.has(name)) {
      // A workflow passes its switch as --dry-run=true or --dry-run=false.
      out[name] = inline === undefined ? true : inline === "true";
    } else if (values.has(name)) {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new Stop(`--${name} needs a value.`);
      out[name] = v;
    } else throw new Stop(`Unknown option: --${name}`);
  }
  return out;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const args = parseArgs(process.argv.slice(2));
    const scheduled = args.scheduled === true;
    const version = typeof args.version === "string" && args.version.trim() ? args.version.trim() : scheduled ? "next" : "";
    if (!version) throw new Stop("Give the version: --version 1.2.0");
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Stop("GITHUB_REPOSITORY isn't set: this runs in the release workflow.");
    release({
      root,
      version,
      notes: typeof args.notes === "string" ? args.notes : undefined,
      database: typeof args.database === "string" ? args.database : undefined,
      minFrom: typeof args["min-from"] === "string" ? args["min-from"] : undefined,
      scheduled,
      dryRun: args["dry-run"] === true,
      secret: process.env.FUOBE_RELEASE_KEY,
      hub: ghHub(repo, root),
      tmp: process.env.RUNNER_TEMP,
    });
  } catch (e) {
    if (e instanceof Stop && e.quiet) {
      console.log(e.message);
      return;
    }
    // One sentence: never a stack or an environment value, and never the key, whatever the message holds.
    const secret = process.env.FUOBE_RELEASE_KEY?.trim();
    const line = String(e instanceof Error ? e.message : e).split(/\r?\n/)[0].slice(0, 300);
    console.log(`::error::${e instanceof Stop ? e.message : `The release stopped: ${secret ? line.split(secret).join("***") : line}`}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
