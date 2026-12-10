import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { KEY_CHANGES_FILE, KEYS_FILE, keysText, newKeyPair, parseKeys, parseRelease, textSha256, verifyRelease } from "../scripts/lib/release.mjs";
import { makeKeys, signChange } from "../scripts/release-keys.mjs";
import { changesDatabase, gitIn, greenJobs, notesOf, parseArgs, planRelease, release, releaseBody, Stop, withVersion, type GitHub } from "../scripts/release.mjs";
import { tempDir } from "./helpers/temp-dir";

// Many git commands in throwaway repositories: slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

/**
 * The release script against throwaway repositories: a checkout, and a bare one that stands for GitHub's. Every key is
 * made here and kept in memory or in the test's own temp folder.
 */

const NOTES = "Sign in from your own Fuobe. | Your library on every device. | One press to update.";
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tempDir("fuobe-release-gitconfig-"), "none"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

interface Repo {
  root: string;
  remote: string;
  git: ReturnType<typeof gitIn>;
  working: ReturnType<typeof newKeyPair>;
  spare: ReturnType<typeof newKeyPair>;
  write(file: string, text: string): void;
  commit(message: string): string;
  push(): void;
}

function makeRepo(o: { keys?: boolean } = {}): Repo {
  const root = tempDir("fuobe-release-repo-");
  const remote = tempDir("fuobe-release-remote-");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote], { env: ENV });
  const git = gitIn(root, ENV);
  git(["init", "--quiet", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["remote", "add", "origin", remote]);
  const working = newKeyPair();
  const spare = newKeyPair();
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  const push = () => void git(["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
  write("package.json", `{\n  "name": "fuobe",\n  "version": "0.1.0",\n  "dependencies": { "x": "1.0.0" },\n  "packageManager": "pnpm@10.34.9"\n}\n`);
  write(KEYS_FILE, keysText(o.keys === false ? [] : [{ name: "working", key: working.key }, { name: "spare", key: spare.key }]));
  write("src/server/db.ts", "export const TABLES = `CREATE TABLE IF NOT EXISTS settings (key TEXT)`;\n");
  commit("Start");
  push();
  return { root, remote, git, working, spare, write, commit, push };
}

function hub(o: { green?: boolean; fail?: boolean } = {}) {
  const calls: { tag: string; title: string; body: string }[] = [];
  const state = { fail: o.fail ?? false };
  const h: GitHub = {
    checks: () => (o.green === false ? { green: false, why: "test (shard 3 of 8) didn't pass" } : { green: true, why: "" }),
    hasRelease: (tag) => calls.some((c) => c.tag === tag),
    release: (tag, title, bodyFile) => {
      if (state.fail) throw new Error("gh: 502");
      calls.push({ tag, title, body: fs.readFileSync(bodyFile, "utf8") });
    },
  };
  return { hub: h, calls, state };
}

function run(repo: Repo, o: Partial<Parameters<typeof release>[0]> & { hub: GitHub }) {
  const said: string[] = [];
  const result = release({ root: repo.root, version: "0.2.0", notes: NOTES, env: ENV, secret: repo.working.secret, now: new Date("2026-01-31T09:00:00.500Z"), nodeVersion: "22.23.4", say: (l) => said.push(l), tmp: repo.root, ...o });
  return { result, said };
}

const stops = (fn: () => unknown): Stop => {
  try {
    fn();
  } catch (e) {
    if (e instanceof Stop) return e;
    throw e;
  }
  throw new Error("It didn't stop.");
};

describe("the release script", () => {
  it("a dry run does everything except the commit, the tag and the release, and changes no file", () => {
    const repo = makeRepo();
    const head = repo.git(["rev-parse", "HEAD"]);
    const before = fs.readFileSync(path.join(repo.root, "package.json"), "utf8");
    const h = hub();
    const { result, said } = run(repo, { hub: h.hub, dryRun: true, secret: undefined });
    expect(result.dryRun).toBe(true);
    expect(result.wouldStop).toEqual([]);
    expect(result.release).toMatchObject({ version: "0.2.0", commit: head, date: "2026-01-31T09:00:00Z", node: "22.0.0", pnpm: "10.34.9", database: false, minFrom: "0.2.0" });
    expect(result.release.notes).toEqual(["Sign in from your own Fuobe.", "Your library on every device.", "One press to update."]);
    expect(parseRelease(result.text)).toEqual(result.release);
    // Signed and checked, with a key of the run's own: not one of the repository's.
    expect(result.signature).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    expect(verifyRelease({ release: result.text, signature: result.signature }, [repo.working.key, repo.spare.key])).toBeNull();
    expect(said.at(-1)).toBe("Dry run: signed with a key made for this run. Nothing was committed, tagged or released.");
    expect(repo.git(["rev-parse", "HEAD"])).toBe(head);
    expect(repo.git(["status", "--porcelain"])).toBe("");
    expect(repo.git(["tag", "-l"])).toBe("");
    expect(fs.readFileSync(path.join(repo.root, "package.json"), "utf8")).toBe(before);
    expect(fs.existsSync(path.join(repo.root, "release.json"))).toBe(false);
    expect(execFileSync("git", ["ls-remote", "--tags", repo.remote], { env: ENV, encoding: "utf8" })).toBe("");
    expect(h.calls).toEqual([]);
  });

  it("a dry run lists what a release would stop on and goes on: no trusted key, checks that aren't green, a commit that isn't the newest", () => {
    const repo = makeRepo({ keys: false });
    repo.write("note.txt", "x\n");
    repo.commit("Not pushed");
    const { result, said } = run(repo, { hub: hub({ green: false }).hub, dryRun: true, secret: undefined });
    expect(result.wouldStop).toHaveLength(3);
    expect(result.wouldStop[0]).toMatch(/isn't the newest of main/);
    expect(result.wouldStop[1]).toMatch(/aren't green \(test \(shard 3 of 8\) didn't pass\)/);
    expect(result.wouldStop[2]).toMatch(/release-keys\.pub holds no key yet/);
    expect(said.filter((l) => l.startsWith("A release would stop here: "))).toHaveLength(3);
    expect(repo.git(["tag", "-l"])).toBe("");
  });

  it("a release sets the version, writes release.json and its signature, commits, tags, pushes and makes the GitHub release", () => {
    const repo = makeRepo();
    const from = repo.git(["rev-parse", "HEAD"]);
    const h = hub();
    const { result, said } = run(repo, { hub: h.hub });
    expect(result.tag).toBe("v0.2.0");
    const text = fs.readFileSync(path.join(repo.root, "release.json"), "utf8");
    const signature = fs.readFileSync(path.join(repo.root, "release.json.sig"), "utf8");
    const made = verifyRelease({ release: text, signature }, parseKeys(fs.readFileSync(path.join(repo.root, KEYS_FILE), "utf8")).map((k) => k.key));
    expect(made).toMatchObject({ version: "0.2.0", commit: from, minFrom: "0.2.0", database: false });
    expect(signature).toMatch(/^[A-Za-z0-9+/]{86}==\n$/);
    // package.json: only the version line changed, and release.json holds the file's fingerprint.
    const pkg = fs.readFileSync(path.join(repo.root, "package.json"), "utf8");
    expect(JSON.parse(pkg)).toEqual({ name: "fuobe", version: "0.2.0", dependencies: { x: "1.0.0" }, packageManager: "pnpm@10.34.9" });
    expect(made?.packageSha256).toBe(textSha256(pkg));
    // The tagged commit is a child of the commit the release names, and changes the three files only.
    expect(repo.git(["rev-parse", "v0.2.0^{commit}"])).toBe(repo.git(["rev-parse", "HEAD"]));
    expect(repo.git(["rev-parse", "HEAD^"])).toBe(from);
    expect(repo.git(["diff", "--name-only", "HEAD^", "HEAD"]).split("\n").sort()).toEqual(["package.json", "release.json", "release.json.sig"]);
    expect(repo.git(["log", "-1", "--format=%s"])).toBe("Release 0.2.0");
    expect(repo.git(["status", "--porcelain"])).toBe("");
    const remote = execFileSync("git", ["ls-remote", repo.remote], { env: ENV, encoding: "utf8" });
    expect(remote).toContain(`${repo.git(["rev-parse", "HEAD"])}\trefs/heads/main`);
    expect(remote).toContain("refs/tags/v0.2.0");
    expect(h.calls).toEqual([{ tag: "v0.2.0", title: "Fuobe 0.2.0", body: "- Sign in from your own Fuobe.\n- Your library on every device.\n- One press to update.\n" }]);
    expect(said.at(-1)).toBe("Released v0.2.0.");
    // No line it says holds the key.
    expect(said.join("\n")).not.toContain(repo.working.secret);
    expect(fs.readdirSync(repo.root).filter((f) => f.startsWith(".release-notes"))).toEqual([]);
  });

  it("stops with a plain sentence, and nothing is committed or tagged", () => {
    const cases: [string, (repo: Repo) => Partial<Parameters<typeof release>[0]>, RegExp, { keys?: boolean }?][] = [
      ["no trusted key", () => ({}), /release-keys\.pub holds no key yet, so no install would believe this release\. Make the keys first/, { keys: false }],
      ["no signing key", () => ({ secret: "" }), /The release key isn't set\. Add it as the secret FUOBE_RELEASE_KEY/],
      ["a key that isn't a key", () => ({ secret: "hello" }), /The release key can't be read/],
      ["a key that isn't trusted", () => ({ secret: newKeyPair().secret }), /The release key isn't one of the keys in release-keys\.pub/],
      ["checks that aren't green", () => ({ hub: hub({ green: false }).hub }), /The checks of [0-9a-f]{12} aren't green/],
      ["a version that isn't one", () => ({ version: "1.2" }), /The version is three numbers/],
      ["too few lines", () => ({ notes: "one | two" }), /What's new is 3 to 6 lines: 2 given/],
      ["a wrong database answer", () => ({ database: "maybe" }), /--database is auto, yes or no/],
      ["an oldest version newer than the release", () => ({ minFrom: "0.3.0" }), /can't be newer than the release/],
    ];
    for (const [name, opts, message, make] of cases) {
      const repo = makeRepo(make);
      const head = repo.git(["rev-parse", "HEAD"]);
      const stop = stops(() => run(repo, { hub: hub().hub, ...opts(repo) }));
      expect(stop.message, name).toMatch(message);
      expect(stop.quiet, name).toBe(false);
      expect(repo.git(["rev-parse", "HEAD"]), name).toBe(head);
      expect(repo.git(["status", "--porcelain"]), name).toBe("");
      expect(repo.git(["tag", "-l"]), name).toBe("");
    }
  });

  it("stops for a checkout that has changes, and for a commit that isn't the newest of main", () => {
    const repo = makeRepo();
    repo.write("package.json", fs.readFileSync(path.join(repo.root, "package.json"), "utf8").replace("1.0.0", "1.0.1"));
    expect(stops(() => run(repo, { hub: hub().hub })).message).toMatch(/Tracked files differ from the commit/);
    repo.git(["checkout", "--quiet", "--", "package.json"]);
    repo.write("later.txt", "x\n");
    repo.commit("Later, not pushed");
    expect(stops(() => run(repo, { hub: hub().hub })).message).toMatch(/This commit isn't the newest of main/);
    expect(repo.git(["tag", "-l"])).toBe("");
  });

  it("when main moved on meanwhile, the push is refused and the checkout is as it was", () => {
    const repo = makeRepo();
    const head = repo.git(["rev-parse", "HEAD"]);
    // The remote gets a commit between the look at main and the push.
    const sneaky: GitHub = {
      ...hub().hub,
      checks: () => {
        const other = tempDir("fuobe-release-other-");
        execFileSync("git", ["clone", "--quiet", repo.remote, other], { env: ENV });
        fs.writeFileSync(path.join(other, "more.txt"), "x\n");
        execFileSync("git", ["-C", other, "add", "-A"], { env: ENV });
        execFileSync("git", ["-C", other, "commit", "--quiet", "-m", "More"], { env: ENV });
        execFileSync("git", ["-C", other, "push", "--quiet", "origin", "HEAD:refs/heads/main"], { env: ENV });
        return { green: true, why: "" };
      },
    };
    expect(stops(() => run(repo, { hub: sneaky })).message).toMatch(/couldn't be pushed to main .* Nothing was released\./);
    expect(repo.git(["rev-parse", "HEAD"])).toBe(head);
    expect(repo.git(["tag", "-l"])).toBe("");
    expect(repo.git(["status", "--porcelain", "--untracked-files=no"])).toBe("");
    expect(execFileSync("git", ["ls-remote", "--tags", repo.remote], { env: ENV, encoding: "utf8" })).toBe("");
  });

  it("a release whose GitHub release couldn't be made is finished by running it again", () => {
    const repo = makeRepo();
    const h = hub({ fail: true });
    expect(stops(() => run(repo, { hub: h.hub })).message).toMatch(/v0\.2\.0 is tagged and pushed, and its GitHub release couldn't be made\. Run this again with the same version/);
    h.state.fail = false;
    const { said } = run(repo, { hub: h.hub });
    expect(said).toEqual(["v0.2.0 was tagged before: its GitHub release is made now."]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].body).toContain("- One press to update.");
    const again = stops(() => run(repo, { hub: h.hub }));
    expect(again.message).toBe("0.2.0 is already released.");
    expect(again.quiet).toBe(true);
  });

  it("the next release: its version, what it keeps from the last one, and whether it changes the database", () => {
    const repo = makeRepo();
    run(repo, { hub: hub().hub });
    expect(stops(() => run(repo, { hub: hub().hub, version: "0.3.0" })).message).toBe("Nothing changed since 0.2.0.");
    repo.write("src/app/page.tsx", "export default function Page() { return null; }\n");
    repo.commit("A page");
    repo.push();
    expect(stops(() => run(repo, { hub: hub().hub, version: "0.1.9" })).message).toBe("0.1.9 isn't newer than the last release, 0.2.0.");
    const second = run(repo, { hub: hub().hub, version: "next", notes: "A | B | C | D" }).result;
    expect(second.release).toMatchObject({ version: "0.2.1", minFrom: "0.2.0", database: false, notes: ["A", "B", "C", "D"] });
    repo.write("src/server/db.ts", "export const TABLES = `CREATE TABLE IF NOT EXISTS settings (key TEXT);\n  CREATE TABLE IF NOT EXISTS more (id TEXT)`;\n");
    repo.commit("A table");
    repo.push();
    expect(changesDatabase(repo.git, "v0.2.1", "HEAD")).toBe(true);
    const third = run(repo, { hub: hub().hub, version: "0.3.0", minFrom: "0.2.1" }).result;
    expect(third.release).toMatchObject({ version: "0.3.0", minFrom: "0.2.1", database: true });
    repo.write("docs/x.md", "CREATE TABLE in words\n");
    repo.commit("Words");
    repo.push();
    expect(run(repo, { hub: hub().hub, version: "0.3.1", database: "no" }).result.release.database).toBe(false);
    expect(repo.git(["tag", "-l"]).split("\n")).toEqual(["v0.2.0", "v0.2.1", "v0.3.0", "v0.3.1"]);
  });

  it("a run on a timer ends quietly when release-notes.txt says nothing new, and releases when it does", () => {
    const repo = makeRepo();
    const first = stops(() => run(repo, { hub: hub().hub, version: "next", notes: undefined, scheduled: true }));
    expect(first.message).toBe("There is no release yet: give the first one its version.");
    run(repo, { hub: hub().hub });
    repo.write("x.txt", "x\n");
    repo.commit("X");
    repo.push();
    const none = stops(() => run(repo, { hub: hub().hub, version: "next", notes: undefined, scheduled: true }));
    expect(none.message).toBe("release-notes.txt has nothing new since the last release.");
    expect(none.quiet).toBe(true);
    repo.write("release-notes.txt", "Sign in from your own Fuobe.\nYour library on every device.\nOne press to update.\n");
    repo.commit("The same lines");
    repo.push();
    expect(stops(() => run(repo, { hub: hub().hub, version: "next", notes: undefined, scheduled: true })).quiet).toBe(true);
    repo.write("release-notes.txt", "# what's new\n- Faster previews.\n- A new look for Settings.\n- Fixes for long clips.\n");
    repo.commit("New lines");
    repo.push();
    const made = run(repo, { hub: hub().hub, version: "next", notes: undefined, scheduled: true }).result;
    expect(made.release).toMatchObject({ version: "0.2.1", notes: ["Faster previews.", "A new look for Settings.", "Fixes for long clips."] });
  });

  it("the small parts", () => {
    expect(notesOf(" a | b |  | c ")).toEqual(["a", "b", "c"]);
    expect(notesOf("- a\n* b\r\n# not a line\nc\n")).toEqual(["a", "b", "c"]);
    expect(releaseBody(["a", "b"])).toBe("- a\n- b\n");
    expect(withVersion('{\n  "name": "x",\n  "version": "0.1.0",\n  "dependencies": { "version": "9" }\n}\n', "1.0.0")).toBe('{\n  "name": "x",\n  "version": "1.0.0",\n  "dependencies": { "version": "9" }\n}\n');
    expect(() => withVersion("{}", "1.0.0")).toThrow(/no version line/);
    expect(parseArgs(["--version", "1.2.0", "--notes=a | b", "--dry-run", "--min-from", ""])).toEqual({ version: "1.2.0", notes: "a | b", "dry-run": true, "min-from": "" });
    expect(parseArgs(["--dry-run=false", "--scheduled=true"])).toEqual({ "dry-run": false, scheduled: true });
    expect(() => parseArgs(["--nope"])).toThrow(/Unknown option: --nope/);
    expect(() => parseArgs(["--version"])).toThrow(/--version needs a value/);
  });

  it("the commit's checks are green when build, every test shard and old-apps passed; the job that delivers isn't one of them", () => {
    const ok = [{ name: "build", conclusion: "success" }, ...[1, 2, 3].map((n) => ({ name: `test (${n})`, conclusion: "success" })), { name: "old-apps", conclusion: "success" }];
    expect(greenJobs(ok)).toEqual({ green: true, why: "" });
    expect(greenJobs([...ok, { name: "deploy", conclusion: "failure" }]).green).toBe(true);
    expect(greenJobs(ok.map((j) => (j.name === "test (2)" ? { ...j, conclusion: "failure" } : j)))).toEqual({ green: false, why: "test (2) didn't pass" });
    expect(greenJobs(ok.filter((j) => j.name !== "old-apps"))).toEqual({ green: false, why: "no old-apps job ran on this commit" });
    expect(greenJobs(ok.map((j) => (j.name === "build" ? { ...j, conclusion: null } : j))).green).toBe(false);
    expect(greenJobs([])).toEqual({ green: false, why: "no build, test, old-apps job ran on this commit" });
  });
});

describe("the keys of a release", () => {
  it("new pairs go to a folder outside the repository, one file each, and only the public halves reach release-keys.pub", () => {
    const repo = makeRepo({ keys: false });
    const folder = path.join(tempDir("fuobe-release-keys-"), "keys");
    expect(() => makeKeys({ root: repo.root, folder: path.join(repo.root, "keys") })).toThrow(/outside the repository/);
    expect(() => makeKeys({ root: repo.root, folder: repo.root })).toThrow(/outside the repository/);
    const { made, wrote } = makeKeys({ root: repo.root, folder });
    expect(wrote).toBe(true);
    expect(made.map((k) => k.name)).toEqual(["working", "spare"]);
    expect(fs.readdirSync(folder).sort()).toEqual(["fuobe-release-spare.key", "fuobe-release-working.key"]);
    const file = fs.readFileSync(path.join(repo.root, KEYS_FILE), "utf8");
    expect(parseKeys(file)).toEqual(made.map(({ name, key }) => ({ name, key })));
    for (const k of made) expect(file).not.toContain(fs.readFileSync(k.file, "utf8").trim());
    // A key is never written over.
    expect(() => makeKeys({ root: repo.root, folder })).toThrow(/is already there/);
    // The working key releases; the spare does too.
    repo.commit("Keys");
    repo.push();
    const secret = fs.readFileSync(made[1].file, "utf8");
    expect(run(repo, { hub: hub().hub, secret }).result.tag).toBe("v0.2.0");
  });

  it("a changed list needs a signed change: signed by a key the last release trusts, an install on that release follows it", () => {
    const repo = makeRepo();
    run(repo, { hub: hub().hub });
    const old = [repo.working.key, repo.spare.key];
    const folder = tempDir("fuobe-release-keys-");
    const { made } = makeKeys({ root: repo.root, folder, name: "working" });
    const next = made[0];
    repo.write(KEYS_FILE, keysText([{ name: "working", key: next.key }, { name: "spare", key: repo.spare.key }]));
    repo.commit("A new working key");
    repo.push();
    const nextSecret = fs.readFileSync(next.file, "utf8");
    // With no signed change the release stops: installs on 0.2.0 wouldn't believe it.
    expect(stops(() => run(repo, { hub: hub().hub, version: "0.3.0", secret: nextSecret })).message).toMatch(/The keys in release-keys\.pub changed since v0\.2\.0 with no signed change\. Sign the new list with a key v0\.2\.0 trusts/);
    // A key the old list doesn't hold can't sign the change.
    const strangerFile = path.join(folder, "stranger.key");
    fs.writeFileSync(strangerFile, `${newKeyPair().secret}\n`);
    expect(() => signChange({ root: repo.root, keyFile: strangerFile })).toThrow(/isn't one the list before this change trusts/);
    expect(() => signChange({ root: repo.root, keyFile: next.file })).toThrow(/isn't one the list before this change trusts/);
    expect(fs.existsSync(path.join(repo.root, KEY_CHANGES_FILE))).toBe(false);
    // The spare signs it.
    const spareFile = path.join(folder, "spare.key");
    fs.writeFileSync(spareFile, `${repo.spare.secret}\n`);
    expect(signChange({ root: repo.root, keyFile: spareFile })).toEqual({ place: 1, keys: [next.key, repo.spare.key] });
    expect(() => signChange({ root: repo.root, keyFile: spareFile })).toThrow(/holds the same keys as before/);
    repo.commit("The signed change");
    repo.push();
    const plan = planRelease({ root: repo.root, git: repo.git, version: "0.3.0", notes: NOTES });
    expect(plan.keys).toEqual([next.key, repo.spare.key]);
    expect(plan.changes).toHaveLength(1);
    const made3 = run(repo, { hub: hub().hub, version: "0.3.0", secret: nextSecret }).result;
    // An install still on the old list believes the new release only with the signed change beside it.
    expect(verifyRelease({ release: made3.text, signature: made3.signature }, old)).toBeNull();
    expect(verifyRelease({ release: made3.text, signature: made3.signature, keys: plan.changes }, old)?.version).toBe("0.3.0");
    // The key that was replaced no longer releases.
    repo.write("y.txt", "y\n");
    repo.commit("Y");
    repo.push();
    expect(stops(() => run(repo, { hub: hub().hub, version: "0.4.0", secret: repo.working.secret })).message).toMatch(/isn't one of the keys in release-keys\.pub/);
    // No file the tool or the script wrote in the repository holds a private half.
    for (const f of [KEYS_FILE, KEY_CHANGES_FILE, "release.json", "release.json.sig"]) {
      const text = fs.readFileSync(path.join(repo.root, f), "utf8");
      for (const secret of [nextSecret.trim(), repo.spare.secret, repo.working.secret]) expect(text, f).not.toContain(secret);
    }
  });
});

describe("the release workflow", () => {
  const text = fs.readFileSync(path.resolve(__dirname, "..", ".github", "workflows", "release.yml"), "utf8");
  const job = (name: string) => {
    const from = text.indexOf(`\n  ${name}:\n`);
    const rest = text.slice(from + 1);
    const next = rest.slice(3).search(/\n  [a-z-]+:\n/);
    return next < 0 ? rest : rest.slice(0, next + 3);
  };

  it("starts by hand with the version, and on a timer only while a repository variable is on", () => {
    expect(text).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+version:/);
    expect(text).toMatch(/dry_run:[\s\S]*?type: boolean[\s\S]*?default: false/);
    expect(text).toMatch(/schedule:\n\s+- cron: "\d+ \d+ \* \* [0-6]"/);
    expect(job("release")).toContain("github.event_name == 'schedule' && vars.FUOBE_WEEKLY_RELEASE == '1'");
    expect(job("release")).toContain("github.ref == 'refs/heads/main'");
  });

  it("reads the signing key only in the release job, from its secret by name, and never prints it", () => {
    expect(text.match(/\$\{\{\s*secrets\./g)).toHaveLength(1);
    expect(job("release")).toContain("FUOBE_RELEASE_KEY: ${{ secrets.FUOBE_RELEASE_KEY }}");
    expect(job("release")).toContain("environment: release");
    expect(job("dry-run")).not.toMatch(/secrets\.|environment:|contents: write/);
    for (const line of text.split("\n").filter((l) => /\b(echo|printf|cat|tee)\b/.test(l))) expect(line).not.toContain("FUOBE_RELEASE_KEY");
    expect(text).not.toMatch(/set -x|ACTIONS_STEP_DEBUG/);
  });

  it("passes what was typed as values, runs the script with no packages installed, and pins its actions", () => {
    for (const line of text.split("\n").filter((l) => /^\s+(run:|node |git |if |echo )/.test(l))) expect(line, line).not.toContain("${{");
    expect(text).not.toMatch(/pnpm install|npm install|npm ci/);
    for (const use of text.match(/uses: .*/g) ?? []) expect(use).toMatch(/@[0-9a-f]{40} # v\d/);
    expect(job("dry-run")).toContain("--dry-run");
    expect(job("release")).toContain("node scripts/release.mjs --scheduled");
  });
});

describe("this repository's own release files", () => {
  const root = path.resolve(__dirname, "..");
  const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : null);

  it("release-keys.pub holds only lines that read, and a release.json that is here checks against it", () => {
    const keysFile = read(KEYS_FILE);
    expect(keysFile).not.toBeNull();
    const keys = parseKeys(keysFile);
    const lines = keysFile!.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
    expect(lines).toHaveLength(keys.length);
    const release = read("release.json");
    if (release === null) return;
    const changes = read(KEY_CHANGES_FILE);
    const made = verifyRelease({ release, signature: read("release.json.sig") ?? "", ...(changes && { keys: JSON.parse(changes) }) }, keys.map((k) => k.key), changes ? JSON.parse(changes).length : 0);
    expect(made).not.toBeNull();
    expect(made!.version).toBe(JSON.parse(read("package.json")!).version);
  });
});
