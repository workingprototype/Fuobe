import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { KEYS_FILE, keysText, newKeyPair, parseRelease, privateKeyOf, releaseText, signText, textSha256 } from "../scripts/lib/release.mjs";
import { tagProblems, treeFilesSha256 } from "../scripts/lib/release-files.mjs";
import { hostStarter, LAST, oldApps, ownReleaseVersion, plan, realRelease, releaseTags, TWO_INSTALL_SCRIPTS } from "../scripts/old-apps.mjs";
import { gitIn, NEEDED_JOBS, release, withVersion, type GitHub } from "../scripts/release.mjs";
import { tempDir } from "./helpers/temp-dir";

// Many git commands in throwaway repositories: slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

/**
 * Old apps keep working (scripts/old-apps.mjs), against a throwaway repository whose releases hold small stand-ins for
 * the two-install scripts. The Fuobe they are given is a stand-in too: an address and a password, counted, that says
 * whether an app used it. The real starter of that Fuobe is run too, with a stand-in for the server it starts.
 *
 * Most tests tag plain commits and count every such tag as a release (`real` answers that nothing is wrong with it).
 * "only signed releases" makes real ones, with the release script and keys made here, and lets the real check decide.
 */

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tempDir("fuobe-old-apps-gitconfig-"), "none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

/**
 * A stand-in for a release's script: it writes down what it was given, and passes unless its release says not to.
 * `passes` as a number: it passes from that run on (2: it fails once, then passes).
 */
const standIn = (version: string, passes: boolean | number = true) => `import fs from "node:fs";
const said = { version: ${JSON.stringify(version)}, args: process.argv.slice(2), remote: process.env.FUOBE_REMOTE_URL, host: process.env.FUOBE_E2E_HOST, password: process.env.FUOBE_E2E_HOST_PASSWORD, port: process.env.FUOBE_E2E_APP_PORT, cwd: process.cwd() };
fs.appendFileSync(process.env.OLD_APPS_SAID, JSON.stringify(said) + "\\n");
const runs = fs.readFileSync(process.env.OLD_APPS_SAID, "utf8").split("\\n").filter((l) => l.includes(${JSON.stringify(JSON.stringify(version))})).length;
process.exit(${typeof passes === "number" ? `runs >= ${passes} ? 0 : 1` : passes ? 0 : 1});
`;

function makeRepo() {
  const root = tempDir("fuobe-old-apps-repo-");
  const git = gitIn(root, ENV);
  git(["init", "--quiet", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const tag = (version: string, files: Record<string, string> = {}) => {
    write("package.json", `{ "name": "fuobe", "version": "${version}" }\n`);
    for (const [file, text] of Object.entries(files)) write(file, text);
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", `Release ${version}`]);
    git(["tag", "-a", `v${version}`, "-m", `Fuobe ${version}`]);
  };
  write("package.json", `{ "name": "fuobe", "version": "0.0.1" }\n`);
  git(["add", "-A"]);
  git(["commit", "--quiet", "-m", "Start"]);
  return { root, git, write, tag };
}

/**
 * A repository with real releases: a checkout, a bare one that stands for GitHub's, a key made here, and the release
 * script itself for each release.
 */
function signedRepo() {
  const root = tempDir("fuobe-old-apps-signed-");
  const remote = tempDir("fuobe-old-apps-remote-");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote], { env: ENV });
  const git = gitIn(root, ENV);
  git(["init", "--quiet", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["remote", "add", "origin", remote]);
  const key = newKeyPair();
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  const hub: GitHub = { checks: () => ({ green: true, why: "" }), hasRelease: () => false, release: () => {}, deploy: () => {} };
  const make = (version: string) => release({ root, version, notes: "One. | Two. | Three.", env: ENV, secret: key.secret, hub, now: new Date("2026-01-31T09:00:00Z"), nodeVersion: "22.23.4", say: () => {}, tmp: root });
  /** A release of main: these files in a commit, pushed, then the release script. */
  const releaseOf = (version: string, files: Record<string, string> = {}) => {
    for (const [file, text] of Object.entries({ "note.txt": `${version}\n`, ...files })) write(file, text);
    commit(`Work for ${version}`);
    git(["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
    make(version);
  };
  /**
   * What anyone who can push a tag could make: a commit beside main with these files and a list of keys of its
   * maker's own, a release.json for that code signed with the maker's key, and the tag. It checks against itself.
   * `like` is a release whose other lines it copies.
   */
  const strangersRelease = (version: string, like: string, files: Record<string, string>) => {
    const stranger = newKeyPair();
    git(["checkout", "--quiet", "--detach"]);
    write(KEYS_FILE, keysText([{ name: "working", key: stranger.key }]));
    for (const [file, text] of Object.entries(files)) write(file, text);
    const from = commit("Something else");
    const pkg = withVersion(fs.readFileSync(path.join(root, "package.json"), "utf8"), version);
    const text = releaseText({ ...parseRelease(git(["show", `${like}:release.json`]))!, version, commit: from, packageSha256: textSha256(pkg), filesSha256: treeFilesSha256(root, from, { "package.json": pkg }, ENV) });
    write("package.json", pkg);
    write("release.json", text);
    write("release.json.sig", `${signText(text, privateKeyOf(stranger.secret))}\n`);
    commit(`Release ${version}`);
    git(["tag", "-a", `v${version}`, "-m", `Fuobe ${version}`]);
    git(["checkout", "--quiet", "main"]);
  };
  write("package.json", `{\n  "name": "fuobe",\n  "version": "0.1.0",\n  "packageManager": "pnpm@10.34.9"\n}\n`);
  write(KEYS_FILE, keysText([{ name: "working", key: key.key }]));
  write("src/server/db.ts", "export const TABLES = `CREATE TABLE IF NOT EXISTS settings (key TEXT)`;\n");
  commit("Start");
  git(["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
  return { root, git, write, commit, releaseOf, strangersRelease };
}

function check(root: string, o: Partial<Parameters<typeof oldApps>[0]> = {}, used: (version: string) => boolean | Promise<boolean> = () => true) {
  const lines: string[] = [];
  const hosts = { started: 0, stopped: 0, asked: [] as string[] };
  const installed: string[] = [];
  const said = path.join(tempDir("fuobe-old-apps-said-"), "said.jsonl");
  const before = process.env.OLD_APPS_SAID;
  process.env.OLD_APPS_SAID = said;
  const done = oldApps({
    root,
    env: ENV,
    work: tempDir("fuobe-old-apps-work-"),
    log: (l) => lines.push(l),
    startHost: async () => {
      hosts.started++;
      return {
        url: `http://localhost:${4000 + hosts.started}`,
        password: `owner password ${hosts.started}`,
        stop: () => void hosts.stopped++,
        // Asked while it still runs, with the version of the release whose script just passed.
        used: (version: string) => {
          expect(hosts.stopped).toBe(hosts.started - 1);
          hosts.asked.push(version);
          return used(version);
        },
      };
    },
    install: (dir) => void installed.push(path.basename(dir)),
    // The tags of these throwaway repositories are plain commits: each counts as a release, unless a test says not.
    real: () => [],
    ...o,
  }).finally(() => {
    if (before === undefined) delete process.env.OLD_APPS_SAID;
    else process.env.OLD_APPS_SAID = before;
  });
  const heard = () => (fs.existsSync(said) ? fs.readFileSync(said, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { version: string; args: string[]; remote: string; host: string; password: string; port: string; cwd: string }) : []);
  return { done, lines, hosts, installed, heard };
}

describe("the releases it looks at", () => {
  it("are the tags named v<version>, the newest five first", () => {
    expect(releaseTags(["v0.2.0", "v0.10.0", "v0.9.1", "v1.0.0", "v0.1.0", "v0.3.0", "v0.4.0"])).toEqual(["v1.0.0", "v0.10.0", "v0.9.1", "v0.4.0", "v0.3.0"]);
    expect(releaseTags(["v0.2.0", "v0.1.0"])).toEqual(["v0.2.0", "v0.1.0"]);
    expect(releaseTags(["v0.2.0", "v0.3.0", "v0.1.0"], 2)).toEqual(["v0.3.0", "v0.2.0"]);
  });

  it("and no other tag", () => {
    expect(releaseTags(["vnext", "v1.2", "v1.2.3-rc.1", "release-1.2.3", "1.2.3", "v01.2.3", "v1.2.3"])).toEqual(["v1.2.3"]);
    expect(releaseTags([])).toEqual([]);
  });

  it("each with the two-install scripts that release holds", () => {
    const repo = makeRepo();
    repo.tag("0.1.0");
    repo.tag("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0") });
    repo.tag("0.3.0", { [TWO_INSTALL_SCRIPTS[1]]: standIn("0.3.0"), "tests/e2e/another.mjs": "" });
    expect(plan(repo.git)).toEqual([
      { tag: "v0.3.0", scripts: [...TWO_INSTALL_SCRIPTS] },
      { tag: "v0.2.0", scripts: [TWO_INSTALL_SCRIPTS[0]] },
      { tag: "v0.1.0", scripts: [] },
    ]);
  });
});

describe("old apps keep working", () => {
  it("passes with No releases yet, and starts nothing", async () => {
    const repo = makeRepo();
    const c = check(repo.root);
    const result = await c.done;
    expect(result).toEqual({ releases: [], ran: [], failed: [] });
    expect(c.lines).toEqual(["No releases yet."]);
    expect(c.hosts.started).toBe(0);
  });

  it("passes while no release holds a two-install script, and starts nothing", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0");
    repo.tag("0.2.0");
    const c = check(repo.root);
    const result = await c.done;
    expect(result.failed).toEqual([]);
    expect(result.ran).toEqual([]);
    expect(c.lines).toEqual(["v0.2.0: no two-install script in this release.", "v0.1.0: no two-install script in this release.", "No release has a two-install script yet."]);
    expect(c.hosts.started).toBe(0);
    expect(c.installed).toEqual([]);
  });

  it("runs each release's own scripts, from that release's files, against a Fuobe started for each", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    repo.tag("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0"), [TWO_INSTALL_SCRIPTS[1]]: standIn("0.2.0") });
    // What the checkout holds now is not what runs.
    repo.write(TWO_INSTALL_SCRIPTS[0], "process.exit(1);\n");
    const c = check(repo.root, { appPort: 4999 });
    const result = await c.done;
    expect(result.failed).toEqual([]);
    expect(result.ran).toEqual([`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`, `v0.2.0 ${TWO_INSTALL_SCRIPTS[1]}`, `v0.1.0 ${TWO_INSTALL_SCRIPTS[0]}`]);
    const heard = c.heard();
    expect(heard.map((h) => h.version)).toEqual(["0.2.0", "0.2.0", "0.1.0"]);
    expect(heard.map((h) => path.basename(h.cwd))).toEqual(["v0.2.0", "v0.2.0", "v0.1.0"]);
    expect(heard[0].args).toEqual(["--host", "http://localhost:4001", "--app-port", "4999"]);
    expect(heard.map((h) => h.host)).toEqual(["http://localhost:4001", "http://localhost:4002", "http://localhost:4003"]);
    expect(heard.map((h) => h.password)).toEqual(["owner password 1", "owner password 2", "owner password 3"]);
    expect(heard.every((h) => h.port === "4999")).toBe(true);
    expect(c.installed).toEqual(["v0.2.0", "v0.1.0"]);
    expect(c.hosts).toEqual({ started: 3, stopped: 3, asked: ["0.2.0", "0.2.0", "0.1.0"] });
    // What a script starts without saying so links to no Fuobe, whatever this process's environment says.
    expect(heard.every((h) => h.remote === "")).toBe(true);
    expect(c.lines.at(-1)).toBe("\nEvery release's app works with this Fuobe (3 runs).");
    // The owner's password of the Fuobe it started is in no line it wrote.
    expect(c.lines.join("\n")).not.toContain("owner password");
  });

  it("fails when a release's script fails, runs the others all the same, and leaves no checkout behind", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    repo.tag("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0", false) });
    repo.tag("0.3.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.3.0") });
    const work = tempDir("fuobe-old-apps-work-");
    const c = check(repo.root, { work });
    const result = await c.done;
    expect(result.failed).toEqual([`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`]);
    expect(result.ran).toHaveLength(3);
    // The one that failed was run once more, against a Fuobe started anew, and failed again.
    expect(c.heard().map((h) => h.version)).toEqual(["0.3.0", "0.2.0", "0.2.0", "0.1.0"]);
    expect(c.heard().map((h) => h.host)).toEqual(["http://localhost:4001", "http://localhost:4002", "http://localhost:4003", "http://localhost:4004"]);
    expect(c.lines).toContain(`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}: failed, and is run once more`);
    // A script that failed isn't asked about: it failed already.
    expect(c.hosts).toEqual({ started: 4, stopped: 4, asked: ["0.3.0", "0.1.0"] });
    expect(c.lines.at(-1)).toBe(`\n1 failed:\n  - v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`);
    expect(fs.readdirSync(work).filter((d) => d.startsWith("v"))).toEqual([]);
    expect(repo.git(["worktree", "list", "--porcelain"]).match(/^worktree /gm)).toHaveLength(1);
  });

  it("fails for a release whose files can't be made ready, and stops the Fuobe it started when a script can't run", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    const c = check(repo.root, {
      install: () => {
        throw new Error("no such package\nmore");
      },
    });
    expect((await c.done).failed).toEqual(["v0.1.0: no such package"]);
    expect(c.hosts.started).toBe(0);

    const d = check(repo.root, {
      run: () => {
        throw new Error("it can't start");
      },
    });
    expect((await d.done).failed).toEqual(["v0.1.0: it can't start"]);
    expect(d.hosts).toEqual({ started: 1, stopped: 1, asked: [] });
  });

  it("runs a script that failed once more, and passes it when it passes then", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0", 2) });
    repo.tag("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0", 3) });
    const c = check(repo.root);
    const result = await c.done;
    // 0.1.0 failed once and passed; 0.2.0 failed both times (it would pass a third run, which it doesn't get).
    expect(result.failed).toEqual([`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`]);
    expect(c.heard().map((h) => h.version)).toEqual(["0.2.0", "0.2.0", "0.1.0", "0.1.0"]);
    // On GitHub Actions the line is a warning there (it starts with ::warning::).
    const warning = process.env.GITHUB_ACTIONS ? "::warning::" : "";
    expect(c.lines).toContain(`${warning}v0.1.0 ${TWO_INSTALL_SCRIPTS[0]} failed once and passed when it was run again.`);
    expect(c.lines).toContain(`v0.1.0 ${TWO_INSTALL_SCRIPTS[0]}: passed`);
    expect(c.hosts).toEqual({ started: 4, stopped: 4, asked: ["0.1.0"] });

    // With one try only, the first failure is the answer.
    const once = check(repo.root, { tries: 1 });
    expect((await once.done).failed).toEqual([`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`, `v0.1.0 ${TWO_INSTALL_SCRIPTS[0]}`]);
    expect(once.hosts.started).toBe(2);
  });

  it("fails a script that passed without its app ever using the Fuobe it was given", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    repo.tag("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0"), [TWO_INSTALL_SCRIPTS[1]]: standIn("0.2.0") });
    // 0.2.0's scripts pass, and no app of 0.2.0 reached the Fuobe (each ran against one of its own, say).
    const c = check(repo.root, {}, (version) => version !== "0.2.0");
    const result = await c.done;
    expect(result.ran).toHaveLength(3);
    expect(result.failed).toEqual([`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}: its app never used the Fuobe it was given`, `v0.2.0 ${TWO_INSTALL_SCRIPTS[1]}: its app never used the Fuobe it was given`]);
    expect(c.lines).toContain(`v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}: FAILED. It passed, and its app never used the Fuobe it was given (http://localhost:4001). A release's script links its app to the address after --host.`);
    expect(c.lines).toContain(`v0.1.0 ${TWO_INSTALL_SCRIPTS[0]}: passed`);
    expect(c.lines.at(-1)).toMatch(/^\n2 failed:/);
    expect(c.hosts).toEqual({ started: 3, stopped: 3, asked: ["0.2.0", "0.2.0", "0.1.0"] });
    expect(c.lines.join("\n")).not.toContain("owner password");
  });

  it("stops the Fuobe it started when it can't be asked whether it was used, and fails", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    const c = check(repo.root, {}, () => {
      throw new Error("its database can't be read");
    });
    expect((await c.done).failed).toEqual(["v0.1.0: its database can't be read"]);
    expect(c.hosts.started).toBe(1);
    expect(c.hosts.stopped).toBe(1);
  });

  it("looks at the last five only", async () => {
    const repo = makeRepo();
    for (const v of ["0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0", "0.7.0"]) repo.tag(v, { [TWO_INSTALL_SCRIPTS[0]]: standIn(v) });
    const c = check(repo.root);
    expect((await c.done).ran).toHaveLength(5);
    expect(c.heard().map((h) => h.version)).toEqual(["0.7.0", "0.6.0", "0.5.0", "0.4.0", "0.3.0"]);
  });

  it("with --list says what would run, and runs nothing", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    const c = check(repo.root, { list: true });
    const result = await c.done;
    expect(result.releases).toEqual([{ tag: "v0.1.0", scripts: [TWO_INSTALL_SCRIPTS[0]] }]);
    expect(result.ran).toEqual([]);
    expect(c.lines).toEqual([`v0.1.0: ${TWO_INSTALL_SCRIPTS[0]}`]);
    expect(c.hosts.started).toBe(0);
    expect(c.heard()).toEqual([]);
  });

  it("in this repository: says the releases it finds with their scripts, or why it can't", () => {
    const git = gitIn(process.cwd());
    const ran = spawnSync(process.execPath, ["scripts/old-apps.mjs", "--list"], { encoding: "utf8" });
    const said = ran.stdout.trim().split("\n").map((l) => l.trimEnd());
    let releases: ReturnType<typeof plan> | null = null;
    let why = "";
    const left: string[] = [];
    try {
      releases = plan(git, LAST, { real: realRelease(process.cwd(), git), left: (tag, wrong) => left.push(`${tag}: left out, it isn't a release of this history (${wrong})`) });
    } catch (e) {
      why = (e as Error).message;
    }
    if (!releases) {
      // A checkout without the tag of its own release (a test job fetches no tag): it says so, and fails.
      expect(why).toMatch(/isn't here\. This check needs every tag: fetch them all\.$/);
      expect(said).toEqual([...left, why]);
      expect(ran.status).toBe(1);
      return;
    }
    const lines = [...left, ...releases.map((r) => (r.scripts.length ? `${r.tag}: ${r.scripts.join(", ")}` : `${r.tag}: no two-install script in this release.`))];
    if (!releases.length) lines.push("No releases yet.");
    else if (!releases.some((r) => r.scripts.length)) lines.push("No release has a two-install script yet.");
    expect(said).toEqual(lines);
    expect(ran.status).toBe(0);
    // No release yet is said only by a commit that holds no release.json.
    if (!releases.length) expect(ownReleaseVersion(git)).toBeNull();
  });
});

describe("only signed releases of this history are looked at", () => {
  it("a tag named like a release that isn't one runs nothing, takes no place among the last releases, and fails nothing", async () => {
    const repo = signedRepo();
    repo.releaseOf("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0") });
    // A commit of main that is no release, tagged like one: it holds the release.json of 0.2.0.
    repo.write("note.txt", "between\n");
    repo.commit("Between two releases");
    repo.git(["tag", "-a", "v98.0.0", "-m", "Fuobe 98.0.0"]);
    repo.releaseOf("0.3.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.3.0") });
    // A commit beside main with a script that fails, tagged like a release (a tag with words, and a plain one).
    repo.git(["checkout", "--quiet", "--detach"]);
    repo.write(TWO_INSTALL_SCRIPTS[0], standIn("99.0.0", false));
    repo.commit("Beside main");
    repo.git(["tag", "-a", "v99.0.0", "-m", "Fuobe 99.0.0"]);
    repo.git(["tag", "v96.0.0"]);
    repo.git(["checkout", "--quiet", "main"]);
    // And one that brings its own keys, release.json and signature: it checks against itself.
    repo.strangersRelease("97.0.0", "v0.3.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("97.0.0", false) });
    expect(tagProblems(repo.root, repo.git, "v97.0.0", { env: ENV })).toEqual([]);
    expect(repo.git(["tag", "--list", "v*"]).split("\n")).toHaveLength(6);

    const c = check(repo.root, { real: undefined, last: 2 });
    const result = await c.done;
    expect(result.failed).toEqual([]);
    expect(result.releases).toEqual([
      { tag: "v0.3.0", scripts: [TWO_INSTALL_SCRIPTS[0]] },
      { tag: "v0.2.0", scripts: [TWO_INSTALL_SCRIPTS[0]] },
    ]);
    expect(result.ran).toEqual([`v0.3.0 ${TWO_INSTALL_SCRIPTS[0]}`, `v0.2.0 ${TWO_INSTALL_SCRIPTS[0]}`]);
    expect(c.heard().map((h) => h.version)).toEqual(["0.3.0", "0.2.0"]);
    expect(c.installed).toEqual(["v0.3.0", "v0.2.0"]);
    expect(c.lines.slice(0, 4)).toEqual([
      "v99.0.0: left out, it isn't a release of this history (v99.0.0 isn't on a commit of this history.)",
      "v98.0.0: left out, it isn't a release of this history (v98.0.0's release.json names 0.2.0.)",
      "v97.0.0: left out, it isn't a release of this history (v97.0.0 isn't on a commit of this history.)",
      "v96.0.0: left out, it isn't a release of this history (v96.0.0 isn't on a commit of this history.)",
    ]);
    expect(c.lines.at(-1)).toBe("\nEvery release's app works with this Fuobe (2 runs).");
  });

  it("with no release among the tags it says No releases yet, and starts nothing", async () => {
    const repo = signedRepo();
    repo.git(["tag", "-a", "v9.0.0", "-m", "Fuobe 9.0.0"]);
    const c = check(repo.root, { real: undefined });
    expect(await c.done).toEqual({ releases: [], ran: [], failed: [] });
    expect(c.lines).toEqual(["v9.0.0: left out, it isn't a release of this history (v9.0.0 holds no release.json that reads.)", "No releases yet."]);
    expect(c.hosts.started).toBe(0);
  });

  it("a release signed by a key its commit doesn't trust isn't one", async () => {
    const repo = signedRepo();
    repo.releaseOf("0.2.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.2.0") });
    // The release commit made again by hand, on the same parent, signed by someone else: on no commit of main.
    const text = `${repo.git(["show", "v0.2.0:release.json"])}\n`;
    repo.git(["checkout", "--quiet", "--detach", "v0.2.0"]);
    repo.write("release.json.sig", `${signText(text, privateKeyOf(newKeyPair().secret))}\n`);
    repo.git(["add", "-A"]);
    repo.git(["commit", "--quiet", "--amend", "-m", "Release 0.2.0"]);
    const real = realRelease(repo.root, repo.git, ENV);
    repo.git(["tag", "-f", "-a", "v0.2.0", "-m", "Fuobe 0.2.0"]);
    // Seen from that commit itself, the tag is on its history: the signature is what fails.
    expect(real("v0.2.0")).toEqual(["v0.2.0's release.json isn't signed by a key that v0.2.0 trusts."]);
    // And this commit holds that release.json: its own tag must be the release, so the check fails.
    const c = check(repo.root, { real: undefined });
    expect((await c.done).failed).toEqual(["This commit's release.json names 0.2.0, and the tag v0.2.0 here isn't that release: v0.2.0's release.json isn't signed by a key that v0.2.0 trusts."]);
    expect(c.hosts.started).toBe(0);
    // From main, where the tag is beside the history, it isn't on it.
    repo.git(["checkout", "--quiet", "main"]);
    expect(real("v0.2.0")).toEqual(["v0.2.0 isn't on a commit of this history."]);
  });
});

describe("a checkout that can't show its releases fails", () => {
  it("when the commit holds a release.json and its tag isn't there", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { [TWO_INSTALL_SCRIPTS[0]]: standIn("0.1.0") });
    repo.tag("0.2.0", { "release.json": `{ "version": "0.2.0" }\n` });
    expect(ownReleaseVersion(repo.git)).toBe("0.2.0");
    expect((await check(repo.root, { list: true }).done).failed).toEqual([]);

    // The same commit, fetched without its tags.
    repo.git(["tag", "-d", "v0.2.0"]);
    const some = check(repo.root);
    expect(await some.done).toEqual({ releases: [], ran: [], failed: ["This commit's release.json names 0.2.0, and the tag v0.2.0 isn't here. This check needs every tag: fetch them all."] });
    expect(some.lines).toEqual(["This commit's release.json names 0.2.0, and the tag v0.2.0 isn't here. This check needs every tag: fetch them all."]);
    expect(some.hosts.started).toBe(0);
    repo.git(["tag", "-d", "v0.1.0"]);
    const none = check(repo.root, { list: true });
    expect((await none.done).failed).toHaveLength(1);
    expect(none.lines).not.toContain("No releases yet.");
  });

  it("when its release.json names no version", async () => {
    const repo = makeRepo();
    repo.tag("0.1.0", { "release.json": "not a release\n" });
    const c = check(repo.root);
    expect((await c.done).failed).toEqual(["release.json of this commit names no version."]);
  });

  it("when git doesn't work there", async () => {
    const c = check(tempDir("fuobe-old-apps-no-repo-"), { env: { ...ENV, GIT_CEILING_DIRECTORIES: path.dirname(tempDir("fuobe-old-apps-ceiling-")) } });
    const result = await c.done;
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatch(/^git tag didn't work/);
    expect(c.lines).not.toContain("No releases yet.");
  });

  it("and the command exits 1 for it", () => {
    const repo = makeRepo();
    repo.tag("0.2.0", { "release.json": `{ "version": "0.2.0" }\n`, "scripts/placeholder": "" });
    repo.git(["tag", "-d", "v0.2.0"]);
    // The real script, run on that repository: its files are copied in, as a checkout holds them.
    for (const file of ["scripts/old-apps.mjs", "scripts/release.mjs", "scripts/lib/release.mjs", "scripts/lib/release-files.mjs", "tests/e2e/_env.mjs"]) {
      fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
      fs.copyFileSync(file, path.join(repo.root, file));
    }
    const output = path.join(tempDir("fuobe-old-apps-output-"), "out");
    const ran = spawnSync(process.execPath, ["scripts/old-apps.mjs", "--list"], { cwd: repo.root, env: { ...ENV, GITHUB_OUTPUT: output }, encoding: "utf8" });
    expect(ran.status).toBe(1);
    expect(ran.stdout.trim()).toBe("This commit's release.json names 0.2.0, and the tag v0.2.0 isn't here. This check needs every tag: fetch them all.");
    expect(fs.readFileSync(output, "utf8")).toBe("work=false\n");
  });
});

/** A port nobody listens on, free a moment ago. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** A stand-in for the server's program: it writes down how it was started, and answers /api/version. */
const NEXT_STAND_IN = `const fs = require("node:fs");
const http = require("node:http");
const [mode, flag, port, hostFlag, host] = process.argv.slice(2);
const e = process.env;
fs.appendFileSync("started.jsonl", JSON.stringify({ mode, flag, port, hostFlag, host, built: fs.existsSync("built") ? fs.readFileSync("built", "utf8") : "", data: e.FUOBE_DATA_DIR, password: e.FUOBE_PASSWORD, signup: e.FUOBE_PUBLIC_SIGNUP, apps: e.FUOBE_ACCOUNT_APPS, remote: e.FUOBE_REMOTE_URL, telemetry: e.NEXT_TELEMETRY_DISABLED }) + "\\n");
http.createServer((req, res) => {
  res.writeHead(req.url === "/api/version" ? 200 : 404, { "content-type": "application/json" });
  res.end("{}");
}).listen(Number(port), host);
`;

describe("the Fuobe it starts for a script", () => {
  function standInRoot() {
    const root = tempDir("fuobe-old-apps-host-");
    fs.mkdirSync(path.join(root, "node_modules", "next", "dist", "bin"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "next", "dist", "bin", "next"), NEXT_STAND_IN);
    const { packageManager } = JSON.parse(fs.readFileSync("package.json", "utf8")) as { packageManager?: string };
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "stand-in", private: true, ...(packageManager && { packageManager }), scripts: { build: "node build.cjs" } }));
    fs.writeFileSync(path.join(root, "build.cjs"), `require("node:fs").appendFileSync("built", "b");\n`);
    const started = () => fs.readFileSync(path.join(root, "started.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { mode: string; flag: string; port: string; hostFlag: string; host: string; built: string; data: string; password: string; signup: string; apps: string; remote: string; telemetry: string });
    return { root, started };
  }
  const answers = (url: string) => fetch(`${url}/api/version`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  const gone = async (url: string) => {
    for (let i = 0; i < 40; i++) {
      if (!(await answers(url))) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };

  it("is started on the port it was told, with a new data folder and a new password each time, linked to no Fuobe, and stopped", async () => {
    const { root, started } = standInRoot();
    const work = tempDir("fuobe-old-apps-host-work-");
    const port = await freePort();
    const before = process.env.FUOBE_REMOTE_URL;
    // Whatever this process's environment names, the Fuobe it starts asks nobody.
    process.env.FUOBE_REMOTE_URL = "https://example.com";
    try {
      const start = hostStarter({ root, mode: "dev", port, work });
      const one = await start();
      expect(one.url).toBe(`http://localhost:${port}`);
      expect(await answers(one.url)).toBe(true);
      // Nothing used it: it holds no database at all.
      expect(await one.used("0.1.0")).toBe(false);
      one.stop();
      expect(await gone(one.url)).toBe(true);
      const two = await start();
      two.stop();
      expect(await gone(two.url)).toBe(true);

      const runs = started();
      expect(runs.map((r) => [r.mode, r.flag, r.port])).toEqual([["dev", "-p", String(port)], ["dev", "-p", String(port)]]);
      // On this computer only.
      expect(runs.map((r) => [r.hostFlag, r.host])).toEqual([["-H", "127.0.0.1"], ["-H", "127.0.0.1"]]);
      expect(runs.map((r) => r.data)).toEqual([path.join(work, "host-data-1"), path.join(work, "host-data-2")]);
      expect(runs.map((r) => r.password)).toEqual([one.password, two.password]);
      expect(one.password).not.toBe(two.password);
      expect(one.password.length).toBeGreaterThanOrEqual(24);
      for (const r of runs) expect([r.signup, r.apps, r.remote, r.telemetry, r.built]).toEqual(["1", "1", "", "1", ""]);
      // Its output is kept beside its data, and holds no password.
      expect(fs.existsSync(path.join(work, "host-1.log"))).toBe(true);
    } finally {
      if (before === undefined) delete process.env.FUOBE_REMOTE_URL;
      else process.env.FUOBE_REMOTE_URL = before;
    }
  });

  it("as a server runs it: built once, then started for each script", async () => {
    const { root, started } = standInRoot();
    const port = await freePort();
    const start = hostStarter({ root, mode: "build", port, work: tempDir("fuobe-old-apps-host-work-") });
    const one = await start();
    one.stop();
    expect(await gone(one.url)).toBe(true);
    const two = await start();
    two.stop();
    expect(await gone(two.url)).toBe(true);
    expect(started().map((r) => [r.mode, r.built])).toEqual([["start", "b"], ["start", "b"]]);
  });

  it("says so when it doesn't start", async () => {
    const { root } = standInRoot();
    fs.writeFileSync(path.join(root, "node_modules", "next", "dist", "bin", "next"), "process.exit(3);\n");
    const start = hostStarter({ root, mode: "dev", port: await freePort(), work: tempDir("fuobe-old-apps-host-work-") });
    await expect(start()).rejects.toThrow("This checkout's Fuobe didn't start.");
  });
});

describe("the job", () => {
  const workflow = fs.readFileSync(".github/workflows/deploy.yml", "utf8");
  const job = workflow.slice(workflow.indexOf("\n  old-apps:"), workflow.indexOf("\n  deploy:"));

  it("is one of the checks: the deploy waits for it, and so does a release", () => {
    expect(job).toContain("node scripts/old-apps.mjs");
    expect(workflow).toMatch(/\n {2}deploy:\n {4}needs: \[build, test, old-apps\]/);
    expect(NEEDED_JOBS).toContain("old-apps");
  });

  it("has every tag, and no secret", () => {
    expect(job).toMatch(/fetch-depth: 0/);
    expect(job).toMatch(/fetch-tags: true/);
    expect(job).toMatch(/persist-credentials: false/);
    expect(job).not.toMatch(/secrets\./);
    expect(job).toMatch(/permissions:\n {6}contents: read/);
  });

  it("uses actions pinned to a commit", () => {
    const uses = [...job.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });
});
