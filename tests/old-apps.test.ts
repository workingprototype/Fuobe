import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hostStarter, oldApps, ownReleaseVersion, plan, releaseTags, TWO_INSTALL_SCRIPTS } from "../scripts/old-apps.mjs";
import { gitIn, NEEDED_JOBS } from "../scripts/release.mjs";
import { tempDir } from "./helpers/temp-dir";

// Many git commands in throwaway repositories: slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

/**
 * Old apps keep working (scripts/old-apps.mjs), against a throwaway repository whose releases hold small stand-ins for
 * the two-install scripts. The Fuobe they are given is a stand-in too: an address and a password, counted, that says
 * whether an app used it. The real starter of that Fuobe is run too, with a stand-in for the server it starts.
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
    expect(c.lines).toContain(`v0.1.0 ${TWO_INSTALL_SCRIPTS[0]} failed once and passed when it was run again.`);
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
    try {
      releases = plan(git);
    } catch (e) {
      why = (e as Error).message;
    }
    if (!releases) {
      // A checkout without the tag of its own release (a test job fetches no tag): it says so, and fails.
      expect(why).toMatch(/isn't here\. This check needs every tag: fetch them all\.$/);
      expect(said).toEqual([why]);
      expect(ran.status).toBe(1);
      return;
    }
    const lines = releases.map((r) => (r.scripts.length ? `${r.tag}: ${r.scripts.join(", ")}` : `${r.tag}: no two-install script in this release.`));
    if (!releases.length) lines.push("No releases yet.");
    else if (!releases.some((r) => r.scripts.length)) lines.push("No release has a two-install script yet.");
    expect(said).toEqual(lines);
    expect(ran.status).toBe(0);
    // No release yet is said only by a commit that holds no release.json.
    if (!releases.length) expect(ownReleaseVersion(git)).toBeNull();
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
const [mode, flag, port] = process.argv.slice(2);
const e = process.env;
fs.appendFileSync("started.jsonl", JSON.stringify({ mode, flag, port, built: fs.existsSync("built") ? fs.readFileSync("built", "utf8") : "", data: e.FUOBE_DATA_DIR, password: e.FUOBE_PASSWORD, signup: e.FUOBE_PUBLIC_SIGNUP, apps: e.FUOBE_ACCOUNT_APPS, remote: e.FUOBE_REMOTE_URL, telemetry: e.NEXT_TELEMETRY_DISABLED }) + "\\n");
http.createServer((req, res) => {
  res.writeHead(req.url === "/api/version" ? 200 : 404, { "content-type": "application/json" });
  res.end("{}");
}).listen(Number(port));
`;

describe("the Fuobe it starts for a script", () => {
  function standInRoot() {
    const root = tempDir("fuobe-old-apps-host-");
    fs.mkdirSync(path.join(root, "node_modules", "next", "dist", "bin"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "next", "dist", "bin", "next"), NEXT_STAND_IN);
    const { packageManager } = JSON.parse(fs.readFileSync("package.json", "utf8")) as { packageManager?: string };
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "stand-in", private: true, ...(packageManager && { packageManager }), scripts: { build: "node build.cjs" } }));
    fs.writeFileSync(path.join(root, "build.cjs"), `require("node:fs").appendFileSync("built", "b");\n`);
    const started = () => fs.readFileSync(path.join(root, "started.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { mode: string; flag: string; port: string; built: string; data: string; password: string; signup: string; apps: string; remote: string; telemetry: string });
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
