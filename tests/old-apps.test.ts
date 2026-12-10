import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { oldApps, plan, releaseTags, TWO_INSTALL_SCRIPTS } from "../scripts/old-apps.mjs";
import { gitIn, NEEDED_JOBS } from "../scripts/release.mjs";
import { tempDir } from "./helpers/temp-dir";

// Many git commands in throwaway repositories: slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

/**
 * Old apps keep working (scripts/old-apps.mjs), against a throwaway repository whose releases hold small stand-ins for
 * the two-install scripts. The Fuobe they are given is a stand-in too: an address and a password, counted.
 */

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tempDir("fuobe-old-apps-gitconfig-"), "none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

/** A stand-in for a release's script: it writes down what it was given, and passes unless its release says not to. */
const standIn = (version: string, passes = true) => `import fs from "node:fs";
const said = { version: ${JSON.stringify(version)}, args: process.argv.slice(2), host: process.env.FUOBE_E2E_HOST, password: process.env.FUOBE_E2E_HOST_PASSWORD, port: process.env.FUOBE_E2E_APP_PORT, cwd: process.cwd() };
fs.appendFileSync(process.env.OLD_APPS_SAID, JSON.stringify(said) + "\\n");
process.exit(${passes ? 0 : 1});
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

function check(root: string, o: Partial<Parameters<typeof oldApps>[0]> = {}) {
  const lines: string[] = [];
  const hosts = { started: 0, stopped: 0 };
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
      return { url: `http://localhost:${4000 + hosts.started}`, password: `owner password ${hosts.started}`, stop: () => void hosts.stopped++ };
    },
    install: (dir) => void installed.push(path.basename(dir)),
    ...o,
  }).finally(() => {
    if (before === undefined) delete process.env.OLD_APPS_SAID;
    else process.env.OLD_APPS_SAID = before;
  });
  const heard = () => (fs.existsSync(said) ? fs.readFileSync(said, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { version: string; args: string[]; host: string; password: string; port: string; cwd: string }) : []);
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
    expect(c.hosts).toEqual({ started: 3, stopped: 3 });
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
    expect(c.heard().map((h) => h.version)).toEqual(["0.3.0", "0.2.0", "0.1.0"]);
    expect(c.hosts).toEqual({ started: 3, stopped: 3 });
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
    expect(d.hosts).toEqual({ started: 1, stopped: 1 });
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

  it("in this repository: says what it finds, and passes", () => {
    const out = execFileSync(process.execPath, ["scripts/old-apps.mjs", "--list"], { encoding: "utf8" });
    expect(out.trim().length).toBeGreaterThan(0);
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
