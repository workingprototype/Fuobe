#!/usr/bin/env node
// Old apps keep working. For each of the last five releases (the tags v<version>), that release's Fuobe is run as the
// app against this checkout's Fuobe as the one it is linked to, with the release's own two-install scripts
// (tests/e2e/remote-place.mjs, tests/e2e/library-sync.mjs, as that release holds them). So a change here that an older
// app can't live with is seen before it is out.
//
// What a release's script is given: this checkout's Fuobe, already running with a new data folder, sign-in on, public
// sign-up on and linked apps on.
//   node tests/e2e/<script> --host <its address> --app-port <a free port>
//   FUOBE_E2E_HOST (the same address), FUOBE_E2E_HOST_PASSWORD (its owner's password), FUOBE_E2E_APP_PORT
// The script starts its own release's app, from its own checkout, linked to that address (the app's FUOBE_REMOTE_URL),
// and stops what it started. What it starts without saying so links to no Fuobe.
// Exit 0 is a pass only when its app really used the Fuobe it was given: after the script, that Fuobe must hold a
// linked app, or the release's app must have asked it for the newest version. A script that passed without it fails.
// A script that failed is run once more, against a Fuobe started anew: it fails only when it failed both times.
//
// The releases are the tags v<version> that check as signed releases of this commit's history: on this commit or one
// before it, with a release.json signed by a key that commit trusts, and with the code it signs. Any other tag named
// like one is left out, and said. When this commit holds a release.json, its own tag must be among the releases: a
// checkout without its tags fails, and so does a git command that didn't work.
//
// Usage: node scripts/old-apps.mjs [--last 5] [--host-mode dev|build] [--host-port 3481] [--app-port 3482]
//          [--work <folder>] [--list]
//   --list       says which releases and scripts would run, and stops (in a GitHub job: also the output "work")
//   --host-mode  build: `pnpm build` once, then `next start` (as a server runs it); dev (default): `next dev`
// With no release yet it says "No releases yet." and passes. Exits 1 when a release's script failed, when one passed
// without using the Fuobe it was given, or when the releases can't be read.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serverEnv } from "../tests/e2e/_env.mjs";
import { compareVersions, isVersion, RELEASE_FILE } from "./lib/release.mjs";
import { releaseTagProblems } from "./lib/release-files.mjs";
import { gitIn } from "./release.mjs";

/** The two-install scripts a release may hold, in the order they run. */
export const TWO_INSTALL_SCRIPTS = ["tests/e2e/remote-place.mjs", "tests/e2e/library-sync.mjs"];
export const LAST = 5;

/** @typedef {ReturnType<typeof gitIn>} Git */
/**
 * A Fuobe started for one script: its address, its owner's password, how to stop it, and whether an app of a version
 * used it.
 * @typedef {{ url: string, password: string, stop: () => void, used: (version: string) => boolean | Promise<boolean> }} Host
 */

/** The newest releases first: the tags that are v<version>, at most `last` of them. */
export function releaseTags(/** @type {string[]} */ tags, last = LAST) {
  return tags
    .filter((t) => t.startsWith("v") && isVersion(t.slice(1)))
    .sort((a, b) => compareVersions(b.slice(1), a.slice(1)))
    .slice(0, Math.max(0, last));
}

/** The two-install scripts a release holds. */
export function scriptsIn(/** @type {Git} */ git, /** @type {string} */ tag) {
  const held = new Set(git(["ls-tree", "-r", "--name-only", tag, "--", ...TWO_INSTALL_SCRIPTS]).split("\n").map((l) => l.trim()));
  return TWO_INSTALL_SCRIPTS.filter((s) => held.has(s));
}

/** The version the checked-out commit's release.json names: null when the commit holds none. */
export function ownReleaseVersion(/** @type {Git} */ git) {
  if (!git(["ls-tree", "--name-only", "HEAD", "--", RELEASE_FILE])) return null;
  let version;
  try {
    version = JSON.parse(git(["show", `HEAD:${RELEASE_FILE}`])).version;
  } catch {
    version = null;
  }
  if (typeof version !== "string" || !isVersion(version)) throw new Error(`${RELEASE_FILE} of this commit names no version.`);
  return version;
}

/**
 * What is wrong with a tag as a signed release of the checked-out commit's history (releaseTagProblems): none when it
 * is one.
 */
export const realRelease = (/** @type {string} */ root, /** @type {Git} */ git, /** @type {NodeJS.ProcessEnv} */ env = process.env) => (/** @type {string} */ tag) => releaseTagProblems(root, git, tag, { on: "HEAD", env });

/**
 * What would run: each of the last releases with its scripts. `real` says what is wrong with a tag as a release (none:
 * it is one). A tag that isn't one takes no place among the last releases and runs nothing: `left` is told of it.
 *
 * A git command that doesn't work throws, and so does a commit whose release.json names a release with no tag here (a
 * checkout without its tags would else pass as "No releases yet."), or whose own tag isn't that release.
 * @param {Git} git
 * @param {number} [last]
 * @param {{ real?: (tag: string) => string[], left?: (tag: string, why: string) => void }} [o]
 */
export function plan(git, last = LAST, o = {}) {
  const all = git(["tag", "--list", "v*"]).split("\n").map((t) => t.trim()).filter(Boolean);
  const own = ownReleaseVersion(git);
  if (own && !all.includes(`v${own}`)) throw new Error(`This commit's ${RELEASE_FILE} names ${own}, and the tag v${own} isn't here. This check needs every tag: fetch them all.`);
  /** @type {{ tag: string, scripts: string[] }[]} */
  const out = [];
  for (const tag of releaseTags(all, all.length)) {
    if (out.length >= Math.max(0, last)) break;
    const wrong = o.real ? o.real(tag) : [];
    if (wrong.length) {
      if (tag === `v${own}`) throw new Error(`This commit's ${RELEASE_FILE} names ${own}, and the tag v${own} here isn't that release: ${wrong[0]}`);
      o.left?.(tag, wrong[0]);
      continue;
    }
    out.push({ tag, scripts: scriptsIn(git, tag) });
  }
  return out;
}

/**
 * Whether a release's app used the Fuobe whose data folder this is: it holds a linked app, or an app of that version
 * asked it for the newest version (each Fuobe asks the one it is linked to, soon after it starts). Read from its
 * database, which only that Fuobe writes: a script that never reached it leaves neither.
 */
export async function hostUsed(/** @type {string} */ dataDir, /** @type {string} */ version) {
  const file = path.join(dataDir, "fuobe.db");
  if (!fs.existsSync(file)) return false;
  const { default: Database } = await import("better-sqlite3");
  const d = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const count = (/** @type {string} */ sql, /** @type {string[]} */ ...args) => {
      try {
        return Number(d.prepare(sql).pluck().get(...args)) || 0;
      } catch {
        // No such table: nothing of that kind was ever written.
        return 0;
      }
    };
    return count("SELECT COUNT(*) FROM account_app_grants") > 0 || count("SELECT COUNT(*) FROM app_installs WHERE version = ?", version) > 0;
  } finally {
    d.close();
  }
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** Stops a server this script started, and the processes it started. */
function stopTree(/** @type {import("node:child_process").ChildProcess} */ child) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

const pnpm = (/** @type {string[]} */ args, /** @type {string} */ cwd, /** @type {NodeJS.ProcessEnv} */ env = process.env) =>
  execFileSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", args, { cwd, env, stdio: "inherit", shell: process.platform === "win32" });

/**
 * This checkout's Fuobe as the one the old apps are linked to: a new data folder each time, sign-in on, public sign-up
 * and linked apps on, and no linked Fuobe of its own (it asks nobody). `used(version)` says whether an app of that
 * version used it (hostUsed).
 * @param {{ root: string, mode: "dev" | "build", port: number, work: string }} o
 * @returns {() => Promise<Host>}
 */
export function hostStarter(o) {
  let built = false;
  let n = 0;
  return async function startHost() {
    if (!fs.existsSync(path.join(o.root, "node_modules"))) pnpm(["install", "--frozen-lockfile"], o.root);
    if (o.mode === "build" && !built) {
      pnpm(["build"], o.root, { ...process.env, NEXT_TELEMETRY_DISABLED: "1" });
      built = true;
    }
    const password = crypto.randomBytes(18).toString("base64url");
    const data = path.join(o.work, `host-data-${++n}`);
    fs.mkdirSync(data, { recursive: true });
    const log = fs.openSync(path.join(o.work, `host-${n}.log`), "a");
    const child = spawn(process.execPath, [path.join(o.root, "node_modules", "next", "dist", "bin", "next"), o.mode === "build" ? "start" : "dev", "-p", String(o.port), "-H", "127.0.0.1"], {
      cwd: o.root,
      env: serverEnv({ FUOBE_DATA_DIR: data, FUOBE_PASSWORD: password, FUOBE_PUBLIC_SIGNUP: "1", FUOBE_ACCOUNT_APPS: "1" }),
      stdio: ["ignore", log, log],
      detached: process.platform !== "win32",
    });
    const url = `http://localhost:${o.port}`;
    const end = Date.now() + 240_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error("This checkout's Fuobe didn't start.");
      const ok = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false);
      if (ok) break;
      if (Date.now() > end) {
        stopTree(child);
        throw new Error("This checkout's Fuobe didn't answer in four minutes.");
      }
      await sleep(1000);
    }
    return { url, password, stop: () => stopTree(child), used: (version) => hostUsed(data, version) };
  };
}

/** A release's files in a folder of their own, with what they need installed. */
function checkoutRelease(/** @type {Git} */ git, /** @type {string} */ tag, /** @type {string} */ dir) {
  git(["worktree", "add", "--detach", "--force", dir, tag]);
  return () => {
    git(["worktree", "remove", "--force", dir], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    git(["worktree", "prune"], { allowFail: true });
  };
}

/**
 * One of a release's scripts, in its own checkout. True when it passed. Its environment names no Fuobe to link to: the
 * script gives its app the address it was handed, so only an app the script linked on purpose reaches that Fuobe.
 */
function runScript(/** @type {string} */ dir, /** @type {string} */ script, /** @type {{ url: string, password: string }} */ host, /** @type {number} */ appPort) {
  try {
    execFileSync(process.execPath, [script, "--host", host.url, "--app-port", String(appPort)], {
      cwd: dir,
      env: serverEnv({ FUOBE_E2E_HOST: host.url, FUOBE_E2E_HOST_PASSWORD: host.password, FUOBE_E2E_APP_PORT: String(appPort) }),
      stdio: "inherit",
      timeout: 30 * 60_000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The whole check. `startHost`, `install`, `run` and `real` can be given (the tests give their own).
 * @param {{
 *   real?: (tag: string) => string[],
 *   root: string, last?: number, appPort?: number, work?: string, list?: boolean, log?: (line: string) => void,
 *   tries?: number,
 *   env?: NodeJS.ProcessEnv, hostMode?: "dev" | "build", hostPort?: number,
 *   startHost?: () => Promise<Host>,
 *   install?: (dir: string) => void,
 *   run?: (dir: string, script: string, host: { url: string, password: string }, appPort: number) => boolean,
 * }} o
 * @returns {Promise<{ releases: { tag: string, scripts: string[] }[], ran: string[], failed: string[] }>}
 */
export async function oldApps(o) {
  const log = o.log ?? console.log;
  const git = gitIn(o.root, o.env ?? process.env);
  /** @type {string[]} */
  const ran = [];
  /** @type {string[]} */
  const failed = [];
  /** @type {{ tag: string, scripts: string[] }[]} */
  let releases;
  try {
    releases = plan(git, o.last ?? LAST, {
      real: o.real ?? realRelease(o.root, git, o.env ?? process.env),
      left: (tag, why) => log(`${tag}: left out, it isn't a release of this history (${why})`),
    });
  } catch (e) {
    const why = e instanceof Error ? e.message.split("\n")[0] : "The releases can't be read.";
    log(why);
    return { releases: [], ran, failed: [why] };
  }
  if (!releases.length) {
    log("No releases yet.");
    return { releases, ran, failed };
  }
  for (const r of releases) log(r.scripts.length ? `${r.tag}: ${r.scripts.join(", ")}` : `${r.tag}: no two-install script in this release.`);
  const withWork = releases.filter((r) => r.scripts.length);
  if (!withWork.length) log("No release has a two-install script yet.");
  if (o.list || !withWork.length) return { releases, ran, failed };

  const work = o.work ?? fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "fuobe-old-apps-"));
  fs.mkdirSync(work, { recursive: true });
  const startHost = o.startHost ?? hostStarter({ root: o.root, mode: o.hostMode ?? "dev", port: o.hostPort ?? 3481, work });
  const install = o.install ?? ((dir) => void pnpm(["install", "--frozen-lockfile"], dir));
  const run = o.run ?? runScript;
  const tries = Math.max(1, o.tries ?? 2);
  for (const r of withWork) {
    const dir = path.join(work, r.tag);
    const remove = checkoutRelease(git, r.tag, dir);
    try {
      install(dir);
      for (const script of r.scripts) {
        const name = `${r.tag} ${script}`;
        log(`\n${name}`);
        let passed = false;
        let used = false;
        let url = "";
        // A script that failed gets one more run: these scripts start servers and a browser, and one slow start
        // shouldn't hold every deploy. One that passed without using its Fuobe is not run again: it would pass again.
        for (let attempt = 1; attempt <= tries && !passed; attempt++) {
          if (attempt > 1) log(`${name}: failed, and is run once more`);
          // Each run meets a Fuobe nobody used before it.
          const host = await startHost();
          url = host.url;
          try {
            passed = run(dir, script, { url: host.url, password: host.password }, o.appPort ?? 3482);
            if (passed) used = await host.used(r.tag.slice(1));
          } finally {
            host.stop();
          }
          if (passed && attempt > 1) log(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}${name} failed once and passed when it was run again.`);
        }
        ran.push(name);
        if (passed && used) {
          log(`${name}: passed`);
        } else if (passed) {
          failed.push(`${name}: its app never used the Fuobe it was given`);
          log(`${name}: FAILED. It passed, and its app never used the Fuobe it was given (${url}). A release's script links its app to the address after --host.`);
        } else {
          failed.push(name);
          log(`${name}: FAILED`);
        }
      }
    } catch (e) {
      failed.push(`${r.tag}: ${e instanceof Error ? e.message.split("\n")[0] : "it didn't run"}`);
      log(`${r.tag}: FAILED`);
    } finally {
      remove();
    }
  }
  log(failed.length ? `\n${failed.length} failed:\n${failed.map((f) => `  - ${f}`).join("\n")}` : `\nEvery release's app works with this Fuobe (${ran.length} run${ran.length === 1 ? "" : "s"}).`);
  return { releases, ran, failed };
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (/** @type {string} */ name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const work = flag("--work");
  const list = argv.includes("--list");
  const result = await oldApps({
    root,
    last: Number(flag("--last") ?? LAST) || LAST,
    appPort: Number(flag("--app-port") ?? 3482),
    work: work ? path.resolve(work) : undefined,
    list,
    hostMode: flag("--host-mode") === "build" ? "build" : "dev",
    hostPort: Number(flag("--host-port") ?? 3481),
  });
  if (list && process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `work=${result.releases.some((r) => r.scripts.length) ? "true" : "false"}\n`);
  process.exit(result.failed.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
