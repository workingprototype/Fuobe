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
import { ownReleaseProblems, releaseTagProblems, tagProblems, treeFilesSha256 } from "./lib/release-files.mjs";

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
 *   --check                    only checks the release this checkout already holds: its release.json against the keys
 *                              and the files of its own tag (a checkout with every tag)
 *
 * Once the commit and the tag are pushed it starts the deploy of main itself (the "Build and deploy" workflow, asked
 * for main with its "deploy" switch on), so a server soon runs the commit that holds the new release.json.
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

/** Whether a job is the needed job `name`: that name, or one of its runs side by side ("test (3)"). */
const isJob = (/** @type {string} */ job, /** @type {string} */ name) => job === name || (job.startsWith(`${name} (`) && job.endsWith(")"));

/**
 * Whether the jobs of a run are all it takes: every needed job is there and passed (one that was skipped didn't), and
 * no other check failed.
 */
export function greenJobs(/** @type {{ name: string, conclusion: string | null }[]} */ jobs) {
  const checks = jobs.filter((j) => !NOT_A_CHECK.test(j.name));
  const missing = NEEDED_JOBS.filter((n) => !checks.some((j) => isJob(j.name, n)));
  if (missing.length) return { green: false, why: `no ${missing.join(", ")} job ran on this commit` };
  const needed = (/** @type {string} */ job) => NEEDED_JOBS.some((n) => isJob(job, n));
  const red = checks.filter((j) => j.conclusion !== "success" && (needed(j.name) || j.conclusion !== "skipped"));
  return red.length ? { green: false, why: `${red.map((j) => j.name).join(", ")} didn't pass` } : { green: true, why: "" };
}

/**
 * The run that says how a commit's checks went: the newest run of the checks' workflow for it that ran to its end,
 * started by a push or by hand (the run a release starts for its own commit). A run that was cancelled, or took
 * another's place before it began, says nothing of the commit.
 */
export function checksRun(/** @type {{ id: number, status: string, event: string, conclusion?: string | null, created_at?: string }[]} */ runs) {
  return runs
    .filter((r) => r.status === "completed" && r.conclusion !== "cancelled" && r.conclusion !== "skipped" && (r.event === "push" || r.event === "workflow_dispatch"))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
}

/**
 * What is wrong with the environment that holds the release key, from GitHub's own description of it and of the
 * branches it lets in: none when only main can use it and a person must approve each use.
 */
export function environmentProblems(/** @type {unknown} */ environment, /** @type {unknown} */ policies) {
  /** @type {string[]} */
  const out = [];
  const env = /** @type {{ protection_rules?: { type?: string, reviewers?: unknown[] }[], deployment_branch_policy?: { protected_branches?: boolean, custom_branch_policies?: boolean } | null }} */ (environment ?? {});
  const reviewers = (env.protection_rules ?? []).some((r) => r?.type === "required_reviewers" && Array.isArray(r.reviewers) && r.reviewers.length > 0);
  if (!reviewers) out.push("it has no required reviewer");
  // Every rule counts, a rule for tags too: a tag can be put on any commit, with any workflow file in it.
  const rules = /** @type {{ branch_policies?: { name?: string, type?: string }[] }} */ (policies ?? {}).branch_policies ?? [];
  const mainOnly = env.deployment_branch_policy?.custom_branch_policies === true && rules.length === 1 && rules[0].name === "main" && (rules[0].type ?? "branch") === "branch";
  if (!mainOnly) out.push("its deployment branches aren't limited to main");
  return out;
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
 * The lowest Node a release runs on: what package.json asks for (engines.node, such as ">=22.12.0"), or without it
 * the Node that made the release and ran its checks, to its second number (22.23.4 gives 22.23.0).
 */
export function lowestNode(/** @type {string} */ packageText, /** @type {string} */ running) {
  let asked;
  try {
    asked = /** @type {{ engines?: { node?: unknown } }} */ (JSON.parse(packageText)).engines?.node;
  } catch {
    asked = undefined;
  }
  const m = typeof asked === "string" ? /^\s*(?:>=|\^|~)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(asked) : null;
  if (m) return `${Number(m[1])}.${Number(m[2] ?? 0)}.${Number(m[3] ?? 0)}`;
  const [major, minor] = running.replace(/^v/, "").split(".");
  return `${Number(major) || 0}.${Number(minor) || 0}.0`;
}

/**
 * Everything a release holds, worked out from the checkout and what was asked. Changes nothing.
 * @param {{ root: string, git: Git, version: string, notes?: string, database?: string, minFrom?: string, scheduled?: boolean, now?: Date, nodeVersion?: string, env?: NodeJS.ProcessEnv }} o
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

  const pkgText = readText(path.join(root, "package.json"));
  if (pkgText === null) throw new Stop("package.json isn't here.");
  // The first release: a Fuobe of the version package.json had until now may update straight to it.
  const before = /^\s*"version"\s*:\s*"([^"]*)"/m.exec(pkgText)?.[1];
  const minFrom = o.minFrom?.trim() || last?.minFrom || (isVersion(before) && compareVersions(/** @type {string} */ (before), version) <= 0 ? /** @type {string} */ (before) : version);
  const pnpm = /"packageManager"\s*:\s*"pnpm@(\d+\.\d+\.\d+)/.exec(pkgText)?.[1];
  if (!pnpm) throw new Stop("package.json names no pnpm version (packageManager).");
  const packageText = withVersion(pkgText, version);
  const node = lowestNode(pkgText, o.nodeVersion ?? process.versions.node);
  const date = `${(o.now ?? new Date()).toISOString().slice(0, 19)}Z`;
  let filesSha256;
  try {
    filesSha256 = treeFilesSha256(root, commit, { "package.json": packageText }, o.env);
  } catch {
    throw new Stop("The commit's files can't be read from git.");
  }
  const release = { version, commit, date, node, pnpm, database, notes, minFrom, packageSha256: textSha256(packageText), filesSha256 };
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

/**
 * A line of what's new as GitHub shows it: the same plain words the app shows. Marks that would make a link, a
 * picture, a heading or bold text are written so they show as themselves, and a name after @ calls nobody.
 */
export function plainLine(/** @type {string} */ line) {
  return line
    .replace(/[\\`*_{}[\]()#+!<>|~&]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : `\\${c}`))
    .replace(/@/g, "@<!-- -->")
    .replace(/:\/\//g, ":<!-- -->//")
    .replace(/\bwww\./gi, (w) => `${w.slice(0, 3)}<!-- -->.`)
    .replace(/^(\s*)(\d+)([.)])/, "$1$2\\$3")
    .replace(/^(\s*)([-=])/, "$1\\$2");
}

/** The GitHub release's text: the lines of what's new. */
export const releaseBody = (/** @type {string[]} */ notes) => `${notes.map((n) => `- ${plainLine(n)}`).join("\n")}\n`;

/**
 * What a release needs of GitHub. Each call goes through the gh program with the workflow's own token.
 * @typedef {object} GitHub
 * @property {(sha: string) => { green: boolean, why: string }} checks Whether the commit's checks passed.
 * @property {(tag: string) => boolean} hasRelease
 * @property {(tag: string, title: string, bodyFile: string) => void} release
 * @property {(branch: string) => void} [deploy] Starts the deploy of that branch's newest commit.
 * @property {() => string[] | null} [environment] What is wrong with the environment that holds the release key (none
 *   when it is set up right); null when GitHub didn't say.
 */

/** The environment that holds the release key (.github/workflows/release.yml). */
export const RELEASE_ENVIRONMENT = "release";

/** The environment a process hands to the programs it starts: everything but the release key. */
export function withoutKey(/** @type {Record<string, string | undefined>} */ env) {
  const rest = { ...env };
  delete rest.FUOBE_RELEASE_KEY;
  return /** @type {NodeJS.ProcessEnv} */ (rest);
}

/** GitHub through gh, for the repository the workflow runs in. */
export function ghHub(/** @type {string} */ repo, /** @type {string} */ root) {
  const gh = (/** @type {string[]} */ args) => execFileSync("gh", args, { cwd: root, env: withoutKey(process.env), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  /** @type {GitHub} */
  const hub = {
    checks(sha) {
      try {
        const runs = JSON.parse(gh(["api", `repos/${repo}/actions/workflows/${CHECKS_WORKFLOW}/runs?head_sha=${sha}&per_page=50`])).workflow_runs ?? [];
        const run = checksRun(runs);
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
    // A run asked for through the API starts, also when the workflow's own token asks: only runs that a push or
    // another event of that token would start are held back.
    deploy(branch) {
      gh(["workflow", "run", CHECKS_WORKFLOW, "--repo", repo, "--ref", branch, "-f", "deploy=true"]);
    },
    environment() {
      try {
        const env = JSON.parse(gh(["api", `repos/${repo}/environments/${RELEASE_ENVIRONMENT}`]));
        const policies = env?.deployment_branch_policy?.custom_branch_policies ? JSON.parse(gh(["api", `repos/${repo}/environments/${RELEASE_ENVIRONMENT}/deployment-branch-policies?per_page=100`])) : {};
        return environmentProblems(env, policies);
      } catch {
        return null;
      }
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
  // No program this starts is handed the release key.
  const env = withoutKey(o.env ?? process.env);
  const git = gitIn(o.root, env);
  /** The deploy of the branch's newest commit, so a server soon runs the commit that holds the new release.json. */
  const startDeploy = () => {
    if (!o.hub.deploy) return;
    try {
      o.hub.deploy(branch);
      say(`The deploy of ${branch} is started.`);
    } catch {
      say(`::warning::The deploy of ${branch} couldn't be started. Start it by hand: run the "Build and deploy" workflow on ${branch} with "deploy" ticked.`);
    }
  };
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

  // A release that got as far as its tag and then stopped: only the GitHub release is left to make. The tag is
  // there, and may be anyone's: nothing is made of it or started for it until it checks as the release it names, on
  // a commit of the branch, signed by a key that commit trusts, with the code its release.json signs.
  const asked = o.version !== "next" && isVersion(o.version) ? `v${o.version}` : null;
  if (asked && !o.dryRun && git(["ls-remote", "--tags", remote, `refs/tags/${asked}`], { allowFail: true })) {
    if (o.hub.hasRelease(asked)) throw new Stop(`${o.version} is already released.`, true);
    const notOurs = (/** @type {string} */ why) => new Stop(`The tag ${asked} is there, and it isn't the release ${o.version} of ${branch}: ${why} Nothing was made of it. Look at who made the tag; to release, use a version that has no tag.`);
    const here = git(["rev-parse", "--verify", "--quiet", `refs/tags/${asked}^{commit}`], { allowFail: true });
    const there = git(["ls-remote", remote, `refs/tags/${asked}`, `refs/tags/${asked}^{}`], { allowFail: true }).split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p[0]);
    // The commit the remote's tag names (the line that ends ^{} for a tag with a message, else the tag's own line).
    const remoteCommit = (there.find((p) => p[1]?.endsWith("^{}")) ?? there[0])?.[0] ?? "";
    if (here && here !== remoteCommit) throw notOurs(`the tag here names another commit than the one on ${remote}.`);
    if (!here) git(["fetch", "--quiet", remote, `refs/tags/${asked}:refs/tags/${asked}`]);
    const tip = git(["ls-remote", remote, `refs/heads/${branch}`], { allowFail: true }).split(/\s+/)[0];
    if (!tip) throw new Stop(`${remote} has no ${branch}.`);
    if (!git(["cat-file", "-t", tip], { allowFail: true })) git(["fetch", "--quiet", remote, `refs/heads/${branch}`]);
    const wrong = releaseTagProblems(o.root, git, asked, { on: tip, env });
    if (wrong.length) throw notOurs(wrong[0]);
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
    startDeploy();
    return { release: tagged, tag: asked, dryRun: false, wouldStop };
  }

  const plan = planRelease({ root: o.root, git, version: o.version, notes: o.notes, database: o.database, minFrom: o.minFrom, scheduled: o.scheduled, now: o.now, nodeVersion: o.nodeVersion, env });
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

  need(() => {
    const wrong = o.hub.environment?.();
    if (wrong === null) say(`GitHub didn't say how the "${RELEASE_ENVIRONMENT}" environment is set up: check that only main can use it and that it has a required reviewer.`);
    else if (wrong?.length) throw new Stop(`The "${RELEASE_ENVIRONMENT}" environment holds the release key, and ${wrong.join(" and ")}. Set both in the repository's settings (Environments), then run this again.`);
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
  /** Nothing reached the remote: take the commit and the tag back, so a second run starts clean. */
  const takeBack = () => {
    git(["tag", "-d", tag], { allowFail: true });
    git(["reset", "--quiet", "--hard", plan.release.commit], { allowFail: true });
  };
  // What an install checks before it brings the release in, checked here before anyone can fetch it.
  const wrong = tagProblems(o.root, git, tag, { believed: plan.text, env });
  if (wrong.length) {
    takeBack();
    throw new Stop(`The tag doesn't hold what release.json signs (${wrong[0]}) Nothing was released.`);
  }
  try {
    git(["push", "--quiet", "--atomic", remote, `HEAD:refs/heads/${branch}`, `refs/tags/${tag}`]);
  } catch (e) {
    takeBack();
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
  startDeploy();
  return { release: plan.release, tag, dryRun: false, wouldStop, text: plan.text, signature };
}

/** The options of a command line. */
export function parseArgs(/** @type {string[]} */ argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {};
  const flags = new Set(["dry-run", "scheduled", "check"]);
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

/**
 * The release a checkout already holds, checked against the keys and the files of its own tag: what it says, and
 * whether it is right. For a checkout that has every tag.
 */
export function checkOwnRelease(/** @type {string} */ root, /** @type {NodeJS.ProcessEnv} */ env = process.env) {
  const found = ownReleaseProblems(root, gitIn(root, env), { needTag: true, env });
  if (found.problems.length) return { ok: false, lines: found.problems };
  return { ok: true, lines: [found.version ? `release.json of ${found.version} checks against the keys and the files of v${found.version}.` : "No release yet."] };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  // The key is read once and taken out of the environment, so no program started from here is handed it.
  const secret = process.env.FUOBE_RELEASE_KEY;
  delete process.env.FUOBE_RELEASE_KEY;
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.check === true) {
      const result = checkOwnRelease(root);
      for (const line of result.lines) console.log(result.ok ? line : `::error::${line}`);
      if (!result.ok) process.exitCode = 1;
      return;
    }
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
      secret,
      hub: ghHub(repo, root),
      tmp: process.env.RUNNER_TEMP,
    });
  } catch (e) {
    if (e instanceof Stop && e.quiet) {
      console.log(e.message);
      return;
    }
    // One sentence: never a stack or an environment value, and never the key, whatever the message holds.
    const key = secret?.trim();
    const line = String(e instanceof Error ? e.message : e).split(/\r?\n/)[0].slice(0, 300);
    console.log(`::error::${e instanceof Stop ? e.message : `The release stopped: ${key ? line.split(key).join("***") : line}`}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
