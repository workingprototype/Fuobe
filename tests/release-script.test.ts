import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { believe, bytesSha256, isBinary, KEY_CHANGES_FILE, KEYS_FILE, keysText, newKeyPair, parseKeyChanges, parseKeys, parseRelease, privateKeyOf, releaseText, signText, textSha256, verifyRelease } from "../scripts/lib/release.mjs";
import { folderFiles, folderProblems, ownReleaseProblems, releaseTagProblems, tagProblems, treeFiles, treeFilesSha256 } from "../scripts/lib/release-files.mjs";
import { makeKeys, signChange } from "../scripts/release-keys.mjs";
import { changesDatabase, checkOwnRelease, checksRun, environmentProblems, gitIn, greenJobs, lowestNode, notesOf, parseArgs, plainLine, planRelease, release, releaseBody, Stop, withoutKey, withVersion, type GitHub } from "../scripts/release.mjs";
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

function hub(o: { green?: boolean; fail?: boolean; noDeploy?: boolean; environment?: string[] | null } = {}) {
  const calls: { tag: string; title: string; body: string }[] = [];
  const deploys: string[] = [];
  const state = { fail: o.fail ?? false };
  const h: GitHub = {
    checks: () => (o.green === false ? { green: false, why: "test (shard 3 of 8) didn't pass" } : { green: true, why: "" }),
    hasRelease: (tag) => calls.some((c) => c.tag === tag),
    release: (tag, title, bodyFile) => {
      if (state.fail) throw new Error("gh: 502");
      calls.push({ tag, title, body: fs.readFileSync(bodyFile, "utf8") });
    },
    deploy: (branch) => {
      if (o.noDeploy) throw new Error("gh: 403");
      deploys.push(branch);
    },
    ...(o.environment !== undefined && { environment: () => o.environment ?? null }),
  };
  return { hub: h, calls, deploys, state };
}

/** A release as an unpacked archive: the tag's files in a folder, with no git beside them. */
function unpacked(repo: Repo, tag: string): string {
  const dir = path.join(tempDir("fuobe-release-unpacked-"), "fuobe");
  execFileSync("git", ["clone", "--quiet", "--depth", "1", "--branch", tag, `file://${repo.remote.replace(/\\/g, "/")}`, dir], { env: ENV, stdio: "ignore" });
  fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
  return dir;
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
    // The oldest version that may update to the first release is the one package.json had until now.
    expect(result.release).toMatchObject({ version: "0.2.0", commit: head, date: "2026-01-31T09:00:00Z", node: "22.23.0", pnpm: "10.34.9", database: false, minFrom: "0.1.0" });
    // The files' fingerprint is the commit's files with the new package.json, worked out again here.
    expect(result.release.filesSha256).toBe(treeFilesSha256(repo.root, head, { "package.json": before.replace('"0.1.0"', '"0.2.0"') }, ENV));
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
    expect(made).toMatchObject({ version: "0.2.0", commit: from, minFrom: "0.1.0", database: false });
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
    expect(said.slice(-2)).toEqual(["Released v0.2.0.", "The deploy of main is started."]);
    // The deploy of main is started once, after the push: the pushed commit is the one that holds release.json.
    expect(h.deploys).toEqual(["main"]);
    // What an install checks of the tag holds, and the checkout's own release checks against its own tag.
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text, env: ENV })).toEqual([]);
    expect(ownReleaseProblems(repo.root, repo.git, { needTag: true, env: ENV })).toEqual({ version: "0.2.0", checked: true, problems: [] });
    expect(made?.filesSha256).toBe(treeFilesSha256(repo.root, "v0.2.0", {}, ENV));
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
    expect(said).toEqual(["v0.2.0 was tagged before: its GitHub release is made now.", "The deploy of main is started."]);
    expect(h.deploys).toEqual(["main"]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].body).toContain("- One press to update.");
    const again = stops(() => run(repo, { hub: h.hub }));
    expect(again.message).toBe("0.2.0 is already released.");
    expect(again.quiet).toBe(true);
  });

  it("a tag of the asked version that is already there and isn't that release of main stops the run: no GitHub release, no deploy", () => {
    const NOT_OURS = (why: string) => `The tag v0.2.0 is there, and it isn't the release 0.2.0 of main: ${why} Nothing was made of it. Look at who made the tag; to release, use a version that has no tag.`;
    /** The release commit of 0.2.0 made by hand on the checked-out commit, signed with this key, and tagged. */
    const byHand = (repo: Repo, secret: string) => {
      const from = repo.git(["rev-parse", "HEAD"]);
      const like = run(repo, { hub: hub().hub, dryRun: true, secret: undefined }).result.release;
      const pkg = withVersion(fs.readFileSync(path.join(repo.root, "package.json"), "utf8"), "0.2.0");
      const text = releaseText({ ...like, commit: from, packageSha256: textSha256(pkg), filesSha256: treeFilesSha256(repo.root, from, { "package.json": pkg }, ENV) });
      repo.write("package.json", pkg);
      repo.write("release.json", text);
      repo.write("release.json.sig", `${signText(text, privateKeyOf(secret))}\n`);
      repo.commit("Release 0.2.0");
      repo.git(["tag", "-a", "v0.2.0", "-m", "Fuobe 0.2.0"]);
    };
    const nothingMade = (repo: Repo, why: string) => {
      const main = execFileSync("git", ["ls-remote", repo.remote, "refs/heads/main"], { env: ENV, encoding: "utf8" });
      const h = hub();
      expect(stops(() => run(repo, { hub: h.hub })).message).toBe(NOT_OURS(why));
      expect(h.calls).toEqual([]);
      expect(h.deploys).toEqual([]);
      expect(execFileSync("git", ["ls-remote", repo.remote, "refs/heads/main"], { env: ENV, encoding: "utf8" })).toBe(main);
    };

    // What anyone who can push a tag could make: a commit beside main with a list of keys of its maker's own, a
    // release.json for that code signed with the maker's key, and the tag. It checks against itself in every way.
    const repo = makeRepo();
    const stranger = newKeyPair();
    repo.git(["checkout", "--quiet", "--detach"]);
    repo.write(KEYS_FILE, keysText([{ name: "working", key: stranger.key }]));
    repo.write("src/added.ts", "export const added = true;\n");
    repo.commit("Something else");
    byHand(repo, stranger.secret);
    repo.git(["push", "--quiet", "origin", "refs/tags/v0.2.0"]);
    repo.git(["checkout", "--quiet", "main"]);
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { env: ENV })).toEqual([]);
    expect(verifyRelease({ release: `${repo.git(["show", "v0.2.0:release.json"])}\n`, signature: repo.git(["show", "v0.2.0:release.json.sig"]) }, [stranger.key])?.version).toBe("0.2.0");
    nothingMade(repo, "v0.2.0 isn't on a commit of this history.");
    // The same in a checkout that never had the tag.
    repo.git(["tag", "-d", "v0.2.0"]);
    nothingMade(repo, "v0.2.0 isn't on a commit of this history.");
    // And with another tag of that name here than the one that is there.
    repo.git(["tag", "-d", "v0.2.0"]);
    repo.git(["tag", "v0.2.0"]);
    nothingMade(repo, "the tag here names another commit than the one on origin.");

    // On main itself, with everything in place except a signature by a key main trusts.
    const onMain = makeRepo();
    byHand(onMain, newKeyPair().secret);
    onMain.git(["push", "--quiet", "origin", "HEAD:refs/heads/main", "refs/tags/v0.2.0"]);
    expect(tagProblems(onMain.root, onMain.git, "v0.2.0", { env: ENV })).toEqual([]);
    nothingMade(onMain, "v0.2.0's release.json isn't signed by a key that v0.2.0 trusts.");

    // A tag of that name on a commit of main that is no release.
    const plain = makeRepo();
    plain.git(["tag", "-a", "v0.2.0", "-m", "Fuobe 0.2.0"]);
    plain.git(["push", "--quiet", "origin", "refs/tags/v0.2.0"]);
    nothingMade(plain, "v0.2.0 holds no release.json that reads.");
  });

  it("a tag is a signed release of a history when it is on it, signed by a key its commit trusts, with the code it signs", () => {
    const repo = makeRepo();
    run(repo, { hub: hub().hub });
    const main = repo.git(["rev-parse", "HEAD"]);
    expect(releaseTagProblems(repo.root, repo.git, "v0.2.0", { on: "HEAD", env: ENV })).toEqual([]);
    expect(releaseTagProblems(repo.root, repo.git, "v0.2.0", { on: main, env: ENV })).toEqual([]);
    // Seen from a later commit of the same history too, and not from the commit before it.
    repo.write("note.txt", "later\n");
    const later = repo.commit("Later");
    expect(releaseTagProblems(repo.root, repo.git, "v0.2.0", { on: later, env: ENV })).toEqual([]);
    expect(releaseTagProblems(repo.root, repo.git, "v0.2.0", { on: `${main}^`, env: ENV })).toEqual(["v0.2.0 isn't on a commit of this history."]);
    expect(releaseTagProblems(repo.root, repo.git, "v0.2.0", { on: "no-such-commit", env: ENV })).toEqual(["v0.2.0 isn't on a commit of this history."]);
    expect(releaseTagProblems(repo.root, repo.git, "v9.9.9", { on: "HEAD", env: ENV })).toEqual(["v9.9.9 names no commit."]);
    // A branch of that name is not the tag.
    repo.git(["branch", "v9.9.9", main]);
    expect(releaseTagProblems(repo.root, repo.git, "v9.9.9", { on: "HEAD", env: ENV })).toEqual(["v9.9.9 names no commit."]);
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
    expect(second.release).toMatchObject({ version: "0.2.1", minFrom: "0.1.0", database: false, notes: ["A", "B", "C", "D"] });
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
    expect(lowestNode('{ "engines": { "node": ">=22.12.0" } }', "22.23.4")).toBe("22.12.0");
    expect(lowestNode('{ "engines": { "node": "^24" } }', "22.23.4")).toBe("24.0.0");
    expect(lowestNode('{ "engines": { "node": "20 || 22" } }', "22.23.4")).toBe("22.23.0");
    expect(lowestNode("{}", "v22.23.4")).toBe("22.23.0");
    expect(lowestNode("not json", "22.23.4")).toBe("22.23.0");
    expect(parseArgs(["--check"])).toEqual({ check: true });
    expect(withoutKey({ A: "1", FUOBE_RELEASE_KEY: "secret" })).toEqual({ A: "1" });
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

  it("a needed check that was skipped didn't pass, and only a job of that very name is the needed one", () => {
    const ok = [{ name: "build", conclusion: "success" }, { name: "test (1)", conclusion: "success" }, { name: "old-apps", conclusion: "success" }];
    expect(greenJobs(ok.map((j) => (j.name === "old-apps" ? { ...j, conclusion: "skipped" } : j)))).toEqual({ green: false, why: "old-apps didn't pass" });
    expect(greenJobs([{ name: "build", conclusion: "success" }, { name: "test (1)", conclusion: "skipped" }, { name: "old-apps", conclusion: "skipped" }])).toEqual({ green: false, why: "test (1), old-apps didn't pass" });
    // Another job that was skipped is no failure.
    expect(greenJobs([...ok, { name: "lint", conclusion: "skipped" }]).green).toBe(true);
    expect(greenJobs([...ok, { name: "lint", conclusion: "cancelled" }])).toEqual({ green: false, why: "lint didn't pass" });
    // "build x", "test(x)" and "tests" are other jobs.
    expect(greenJobs([{ name: "build x", conclusion: "success" }, { name: "test(1)", conclusion: "success" }, { name: "tests", conclusion: "success" }, { name: "old-apps-more", conclusion: "success" }])).toEqual({ green: false, why: "no build, test, old-apps job ran on this commit" });
  });

  it("the run that speaks for a commit is its newest finished one, started by a push or by hand", () => {
    const runs = [
      { id: 1, status: "completed", event: "push", created_at: "2026-01-31T09:00:00Z" },
      { id: 2, status: "completed", event: "workflow_dispatch", created_at: "2026-01-31T10:00:00Z" },
      { id: 3, status: "in_progress", event: "push", created_at: "2026-01-31T11:00:00Z" },
      { id: 4, status: "completed", event: "pull_request", created_at: "2026-01-31T12:00:00Z" },
    ];
    expect(checksRun(runs)?.id).toBe(2);
    expect(checksRun(runs.slice(0, 1))?.id).toBe(1);
    expect(checksRun(runs.slice(2))).toBeUndefined();
    expect(checksRun([])).toBeUndefined();
    // A later run that was cancelled says nothing: the run that ran to its end still speaks.
    const later = [...runs, { id: 5, status: "completed", event: "workflow_dispatch", conclusion: "cancelled", created_at: "2026-01-31T13:00:00Z" }, { id: 6, status: "completed", event: "push", conclusion: "skipped", created_at: "2026-01-31T14:00:00Z" }];
    expect(checksRun(later)?.id).toBe(2);
    expect(checksRun([...later, { id: 7, status: "completed", event: "push", conclusion: "failure", created_at: "2026-01-31T15:00:00Z" }])?.id).toBe(7);
    expect(checksRun(later.slice(4))).toBeUndefined();
  });

  it("what's new reaches GitHub as the plain words the app shows", () => {
    expect(plainLine("Faster previews.")).toBe("Faster previews.");
    expect(plainLine("See [the guide](https://example.com) and ![x](y)")).toBe("See \\[the guide\\]\\(https:<!-- -->//example.com\\) and \\!\\[x\\]\\(y\\)");
    expect(plainLine("Thanks @someone and team@example.com")).toBe("Thanks @<!-- -->someone and team@<!-- -->example.com");
    expect(plainLine("**bold** _it_ `code` # ~x~")).toBe("\\*\\*bold\\*\\* \\_it\\_ \\`code\\` \\# \\~x\\~");
    expect(plainLine("<img src=x> & www.example.com")).toBe("&lt;img src=x&gt; &amp; www<!-- -->.example.com");
    expect(plainLine("1. first")).toBe("1\\. first");
    expect(releaseBody(["A [link](x)", "B"])).toBe("- A \\[link\\]\\(x\\)\n- B\n");
  });

  it("stops before it signs when the environment that holds the key isn't limited to main with a reviewer, and says so in a dry run", () => {
    const repo = makeRepo();
    const wrong = ["it has no required reviewer", "its deployment branches aren't limited to main"];
    const stop = stops(() => run(repo, { hub: hub({ environment: wrong }).hub }));
    expect(stop.message).toBe('The "release" environment holds the release key, and it has no required reviewer and its deployment branches aren\'t limited to main. Set both in the repository\'s settings (Environments), then run this again.');
    expect(repo.git(["tag", "-l"])).toBe("");
    const dry = run(repo, { hub: hub({ environment: wrong.slice(0, 1) }).hub, dryRun: true, secret: undefined });
    expect(dry.result.wouldStop).toEqual(['The "release" environment holds the release key, and it has no required reviewer. Set both in the repository\'s settings (Environments), then run this again.']);
    // GitHub didn't say: the release goes on, with a line to check it by hand.
    const unknown = run(repo, { hub: hub({ environment: null }).hub });
    expect(unknown.said[0]).toMatch(/GitHub didn't say how the "release" environment is set up/);
    expect(unknown.result.tag).toBe("v0.2.0");
    // Set up right: nothing is said of it.
    const repo2 = makeRepo();
    expect(run(repo2, { hub: hub({ environment: [] }).hub }).said.join("\n")).not.toMatch(/environment/);
  });

  it("reads GitHub's description of the environment: a required reviewer, and main as the only branch", () => {
    const reviewers = { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "owner" } }] };
    const env = { name: "release", protection_rules: [reviewers, { type: "branch_policy" }], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
    const main = { total_count: 1, branch_policies: [{ id: 1, name: "main", type: "branch" }] };
    expect(environmentProblems(env, main)).toEqual([]);
    expect(environmentProblems({ ...env, protection_rules: [{ type: "branch_policy" }] }, main)).toEqual(["it has no required reviewer"]);
    expect(environmentProblems({ ...env, protection_rules: [{ type: "required_reviewers", reviewers: [] }] }, main)).toEqual(["it has no required reviewer"]);
    expect(environmentProblems({ ...env, deployment_branch_policy: null }, {})).toEqual(["its deployment branches aren't limited to main"]);
    expect(environmentProblems({ ...env, deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }, {})).toEqual(["its deployment branches aren't limited to main"]);
    expect(environmentProblems(env, { branch_policies: [{ name: "main" }, { name: "release/*" }] })).toEqual(["its deployment branches aren't limited to main"]);
    // A rule for tags opens it to any commit a tag is put on.
    expect(environmentProblems(env, { branch_policies: [{ name: "v*", type: "tag" }, { name: "main", type: "branch" }] })).toEqual(["its deployment branches aren't limited to main"]);
    expect(environmentProblems(env, { branch_policies: [{ name: "main", type: "tag" }] })).toEqual(["its deployment branches aren't limited to main"]);
    expect(environmentProblems({}, {})).toEqual(["it has no required reviewer", "its deployment branches aren't limited to main"]);
    expect(environmentProblems(null, null)).toHaveLength(2);
  });

  it("a release is made though the deploy couldn't be started, with a line that says how to start it by hand", () => {
    const repo = makeRepo();
    const h = hub({ noDeploy: true });
    const { result, said } = run(repo, { hub: h.hub });
    expect(result.tag).toBe("v0.2.0");
    expect(said.at(-1)).toBe('::warning::The deploy of main couldn\'t be started. Start it by hand: run the "Build and deploy" workflow on main with "deploy" ticked.');
    expect(h.calls).toHaveLength(1);
  });

  it("no program it starts is handed the release key", () => {
    const repo = makeRepo();
    // A hook git runs at the commit writes down whether it was handed the key.
    const hook = path.join(repo.root, ".git", "hooks", "post-commit");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nif [ -n "$FUOBE_RELEASE_KEY" ]; then echo handed > hook-said.txt; else echo clean > hook-said.txt; fi\n', { mode: 0o755 });
    const { result } = run(repo, { hub: hub().hub, env: { ...ENV, FUOBE_RELEASE_KEY: repo.working.secret } });
    expect(result.tag).toBe("v0.2.0");
    expect(fs.readFileSync(path.join(repo.root, "hook-said.txt"), "utf8").trim()).toBe("clean");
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

describe("the code a release signs", () => {
  /** A commit made by hand on top of another, with these files changed, and the tag moved to it. */
  function moveTag(repo: Repo, tag: string, onto: string, files: Record<string, string>, keep: string[] = ["package.json", "release.json", "release.json.sig"]) {
    const kept = Object.fromEntries(keep.map((k) => [k, repo.git(["show", `${tag}:${k}`]) + "\n"]));
    repo.git(["checkout", "--quiet", "--detach", onto]);
    for (const [file, text] of Object.entries({ ...kept, ...files })) repo.write(file, text);
    repo.git(["add", "-A"]);
    repo.git(["commit", "--quiet", "--allow-empty", "-m", "Moved"]);
    const made = repo.git(["rev-parse", "HEAD"]);
    repo.git(["tag", "-f", "-a", tag, "-m", "moved", made]);
    return made;
  }

  it("a tag holds what its release.json signs: its parent, the three files it changed, package.json and every file", () => {
    const repo = makeRepo();
    const { result } = run(repo, { hub: hub().hub });
    const text = result.text!;
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text, env: ENV })).toEqual([]);
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { env: ENV })).toEqual([]);
    // Another release.json than the one the install believes.
    const other = releaseText({ ...result.release, notes: ["x", "y", "z"] });
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: other, env: ENV })).toEqual(["v0.2.0's release.json isn't the one that was signed."]);
    expect(tagProblems(repo.root, repo.git, "v9.9.9", { env: ENV })).toEqual(["v9.9.9 holds no release.json that reads."]);
    // The same text with other line ends is the same release.json.
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text.replace(/\n/g, "\r\n"), env: ENV })).toEqual([]);
  });

  it("a tag moved to other code is seen, though release.json, its signature and package.json are the signed ones", () => {
    const repo = makeRepo();
    const { result } = run(repo, { hub: hub().hub });
    const text = result.text!;
    const from = result.release.commit;
    // On the right parent, with one more file changed.
    moveTag(repo, "v0.2.0", from, { "src/server/db.ts": "export const TABLES = ``; // and something else\n" });
    // The moved tag's release.json is the signed one, and its signature checks.
    expect(repo.git(["show", "v0.2.0:release.json"])).toBe(text.trim());
    expect(verifyRelease({ release: `${repo.git(["show", "v0.2.0:release.json"])}\n`, signature: repo.git(["show", "v0.2.0:release.json.sig"]) }, [repo.working.key])?.version).toBe("0.2.0");
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text, env: ENV })).toEqual(["v0.2.0 changes more than the release's own files: src/server/db.ts.", "v0.2.0's files aren't the ones its release.json names."]);
    // With a new file.
    moveTag(repo, "v0.2.0", from, { "src/added.ts": "export {};\n" });
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text, env: ENV })).toEqual(["v0.2.0 changes more than the release's own files: src/added.ts.", "v0.2.0's files aren't the ones its release.json names."]);
    // With another package.json.
    moveTag(repo, "v0.2.0", from, { "package.json": '{ "name": "fuobe", "version": "0.2.0", "scripts": { "postinstall": "x" } }\n' }, ["release.json", "release.json.sig"]);
    expect(tagProblems(repo.root, repo.git, "v0.2.0", { believed: text, env: ENV })).toEqual(["v0.2.0's package.json isn't the one its release.json names.", "v0.2.0's files aren't the ones its release.json names."]);
  });

  it("a tag on another commit than the one after the signed commit is seen", () => {
    const repo = makeRepo();
    const { result } = run(repo, { hub: hub().hub });
    const real = repo.git(["rev-parse", "v0.2.0^{commit}"]);
    // A commit later than the release's own, with the same files: not the release's commit.
    const later = moveTag(repo, "v0.2.0", real, {});
    expect(later).not.toBe(real);
    const problems = tagProblems(repo.root, repo.git, "v0.2.0", { believed: result.text, env: ENV });
    expect(problems[0]).toBe(`v0.2.0's commit doesn't come straight after ${result.release.commit.slice(0, 12)}, the commit its release.json names.`);
    // A tag named for another version than its release.json.
    repo.git(["tag", "-a", "v0.9.0", "-m", "x", real]);
    expect(tagProblems(repo.root, repo.git, "v0.9.0", { env: ENV })).toEqual(["v0.9.0's release.json names 0.2.0."]);
  });

  it("an unpacked archive of a release holds what its release.json signs: a text file whatever its line ends are, any other file byte for byte", () => {
    const BINARY = "\u0000\u0001bin\r\nary\n";
    const repo = makeRepo();
    repo.write("docs/readme.txt", "one\ntwo\n");
    repo.write("bin/data.bin", BINARY);
    // A file that a checkout and an archive hold with other line ends than git does.
    repo.write(".gitattributes", "*.bat text eol=crlf\n");
    repo.write("start.bat", "@echo off\necho Fuobe\n");
    repo.commit("More files");
    repo.push();
    const { result } = run(repo, { hub: hub().hub });
    const dir = unpacked(repo, "v0.2.0");
    expect(folderProblems(dir, { believed: result.text })).toEqual([]);
    expect(folderProblems(dir)).toEqual([]);
    // The same files, by name and fingerprint, as git holds for the tag.
    expect([...folderFiles(dir)].sort()).toEqual([...treeFiles(repo.root, "v0.2.0", ENV)].sort());
    // Line ends turned by an archive or a checkout change nothing.
    fs.writeFileSync(path.join(dir, "docs/readme.txt"), "one\r\ntwo\r\n");
    fs.writeFileSync(path.join(dir, "release.json"), result.text!.replace(/\n/g, "\r\n"));
    expect(folderProblems(dir, { believed: result.text })).toEqual([]);
    // One changed byte, one more file, one file fewer: each is seen.
    fs.writeFileSync(path.join(dir, "docs/readme.txt"), "one\ntwo!\n");
    expect(folderProblems(dir, { believed: result.text })).toEqual(["The folder's files aren't the ones its release.json names."]);
    fs.writeFileSync(path.join(dir, "docs/readme.txt"), "one\ntwo\n");
    expect(folderProblems(dir)).toEqual([]);
    fs.writeFileSync(path.join(dir, "src/more.ts"), "export {};\n");
    expect(folderProblems(dir)).toEqual(["The folder's files aren't the ones its release.json names."]);
    fs.rmSync(path.join(dir, "src/more.ts"));
    // The file whose line ends the archive turned is the signed one all the same.
    expect(fs.readFileSync(path.join(dir, "start.bat"), "utf8")).toBe("@echo off\r\necho Fuobe\r\n");
    expect(repo.git(["show", "v0.2.0:start.bat"])).toBe("@echo off\necho Fuobe");
    // A file that isn't text is held byte for byte: a line end cut short or made longer in it is seen.
    expect(fs.readFileSync(path.join(dir, "bin/data.bin"), "utf8")).toBe(BINARY);
    for (const changed of ["\u0000\u0001bin\nary\n", "\u0000\u0001bin\r\nary\r\n", "\u0000\u0001bin\r\r\nary\n"]) {
      fs.writeFileSync(path.join(dir, "bin/data.bin"), changed);
      expect(folderProblems(dir, { believed: result.text })).toEqual(["The folder's files aren't the ones its release.json names."]);
    }
    fs.writeFileSync(path.join(dir, "bin/data.bin"), BINARY);
    expect(folderProblems(dir)).toEqual([]);
    expect(isBinary(Buffer.from(BINARY))).toBe(true);
    expect(isBinary(Buffer.from("one\r\ntwo\n"))).toBe(false);
    expect(isBinary(Buffer.concat([Buffer.alloc(20_000, "a"), Buffer.from([0])]))).toBe(true);
    expect(bytesSha256(Buffer.from("one\r\ntwo\r\n"))).toBe(textSha256("one\ntwo\n"));
    expect(bytesSha256(Buffer.from("\u0000one\r\ntwo\n"))).not.toBe(bytesSha256(Buffer.from("\u0000one\ntwo\n")));
    fs.rmSync(path.join(dir, "bin/data.bin"));
    expect(folderProblems(dir)).toEqual(["The folder's files aren't the ones its release.json names."]);
    fs.writeFileSync(path.join(dir, "bin/data.bin"), BINARY);
    fs.writeFileSync(path.join(dir, "package.json"), fs.readFileSync(path.join(dir, "package.json"), "utf8").replace("1.0.0", "6.6.6"));
    expect(folderProblems(dir)).toEqual(["The folder's package.json isn't the one its release.json names.", "The folder's files aren't the ones its release.json names."]);
    // Another release.json than the believed one, and a folder with none.
    expect(folderProblems(dir, { believed: releaseText({ ...result.release, notes: ["x", "y", "z"] }) })[0]).toBe("The folder's release.json isn't the one that was signed.");
    expect(folderProblems(tempDir("fuobe-release-empty-"))).toEqual(["The folder holds no release.json that reads."]);
  });

  it("many files and a large one are read from git in parts, with the same answer", () => {
    const repo = makeRepo();
    for (let i = 0; i < 40; i++) repo.write(`many/f${i}.txt`, `file ${i}\n`);
    repo.write("many/same-a.txt", "same\n");
    repo.write("many/same-b.txt", "same\n");
    repo.write("big.bin", "x".repeat(300_000));
    const head = repo.commit("Many");
    const files = treeFiles(repo.root, head, ENV);
    expect(files.size).toBe(46);
    expect(files.get("many/f7.txt")).toBe(textSha256("file 7\n"));
    expect(files.get("many/same-a.txt")).toBe(files.get("many/same-b.txt"));
    expect(files.get("big.bin")).toBe(textSha256("x".repeat(300_000)));
  });
});

describe("replacing a key, end to end, with the checks worked out for real", () => {
  /** The checks of a commit as they are computed, not as a stand-in says: the checkout's own release against its own tag. */
  const computed = (repo: Repo): GitHub => ({
    ...hub().hub,
    checks: () => {
      const found = ownReleaseProblems(repo.root, repo.git, { needTag: true, env: ENV });
      return found.problems.length ? { green: false, why: found.problems[0] } : { green: true, why: "" };
    },
  });
  const read = (repo: Repo, file: string) => fs.readFileSync(path.join(repo.root, file), "utf8");
  const answer = (repo: Repo) => ({ release: read(repo, "release.json"), signature: read(repo, "release.json.sig"), keys: fs.existsSync(path.join(repo.root, KEY_CHANGES_FILE)) ? JSON.parse(read(repo, KEY_CHANGES_FILE)) : undefined });

  it("the documented steps keep main's checks green, the next release goes out, and installs follow", () => {
    const repo = makeRepo();
    const old = [repo.working.key, repo.spare.key];
    run(repo, { hub: computed(repo) });
    expect(checkOwnRelease(repo.root, ENV)).toEqual({ ok: true, lines: ["release.json of 0.2.0 checks against the keys and the files of v0.2.0."] });
    const first = answer(repo);

    // 1. A new working key; 2. its public line in release-keys.pub; 3. the spare signs the change; 4. commit both.
    const folder = tempDir("fuobe-release-keys-");
    const { made } = makeKeys({ root: repo.root, folder, name: "working" });
    const nextSecret = fs.readFileSync(made[0].file, "utf8");
    repo.write(KEYS_FILE, keysText([{ name: "working", key: made[0].key }, { name: "spare", key: repo.spare.key }]));
    const spareFile = path.join(folder, "spare.key");
    fs.writeFileSync(spareFile, `${repo.spare.secret}\n`);
    signChange({ root: repo.root, keyFile: spareFile });
    repo.commit("A new working key, signed by the spare");
    repo.push();

    // The last release.json is signed by the key that was replaced. Held against today's list it fails...
    const today = parseKeys(read(repo, KEYS_FILE)).map((k) => k.key);
    const changes = JSON.parse(read(repo, KEY_CHANGES_FILE));
    expect(verifyRelease({ ...first, keys: changes }, today, changes.length)).toBeNull();
    // ...and held against the keys of its own tag it checks: main stays green.
    expect(ownReleaseProblems(repo.root, repo.git, { needTag: true, env: ENV })).toEqual({ version: "0.2.0", checked: true, problems: [] });
    expect(checkOwnRelease(repo.root, ENV).ok).toBe(true);
    expect(computed(repo).checks("")).toEqual({ green: true, why: "" });

    // 5. The next release, signed by the new key, with the checks computed.
    const third = run(repo, { hub: computed(repo), version: "0.3.0", secret: nextSecret }).result;
    expect(third.tag).toBe("v0.3.0");
    expect(checkOwnRelease(repo.root, ENV)).toEqual({ ok: true, lines: ["release.json of 0.3.0 checks against the keys and the files of v0.3.0."] });
    expect(tagProblems(repo.root, repo.git, "v0.3.0", { believed: third.text, env: ENV })).toEqual([]);

    // An install still on the old files follows the change and believes the release.
    const heard = believe(answer(repo), { keys: old });
    expect(heard?.release.version).toBe("0.3.0");
    expect(heard?.chain).toHaveLength(1);
    // From then on the replaced key is not believed by it, whatever an answer leaves out or puts in its place.
    const known = heard!.chain;
    const forged = releaseText({ ...third.release, version: "9.0.0" });
    const stolen = signText(forged, privateKeyOf(repo.working.secret));
    expect(believe({ release: forged, signature: stolen }, { keys: old })?.release.version).toBe("9.0.0");
    expect(believe({ release: forged, signature: stolen }, { keys: old, known })).toBeNull();
    expect(believe({ release: forged, signature: stolen, keys: known }, { keys: old, known })).toBeNull();
    // An install on the new release holds the change in its own files.
    expect(believe(answer(repo), { keys: today, own: changes })?.release.version).toBe("0.3.0");
    expect(believe({ release: forged, signature: stolen }, { keys: today, own: changes })).toBeNull();

    // A second replacement (the spare this time, signed by the new working key), and the release after it.
    const spare2 = makeKeys({ root: repo.root, folder, name: "spare-two" }).made[0];
    repo.write(KEYS_FILE, keysText([{ name: "working", key: made[0].key }, { name: "spare-two", key: spare2.key }]));
    signChange({ root: repo.root, keyFile: made[0].file });
    repo.commit("A new spare");
    repo.push();
    expect(checkOwnRelease(repo.root, ENV).ok).toBe(true);
    expect(run(repo, { hub: computed(repo), version: "0.4.0", secret: nextSecret }).result.tag).toBe("v0.4.0");
    const fourth = believe(answer(repo), { keys: old, known });
    expect(fourth?.release.version).toBe("0.4.0");
    expect(fourth?.chain).toHaveLength(2);
  });

  it("the computed checks are red for a release.json that isn't its tag's, or whose tag isn't here", () => {
    const repo = makeRepo();
    run(repo, { hub: computed(repo) });
    // Signed by a key the tag doesn't trust.
    const text = read(repo, "release.json");
    repo.write("release.json.sig", `${signText(text, privateKeyOf(newKeyPair().secret))}\n`);
    expect(checkOwnRelease(repo.root, ENV)).toEqual({ ok: false, lines: ["release.json isn't signed by a key that v0.2.0 trusts."] });
    repo.git(["checkout", "--quiet", "--", "release.json.sig"]);
    // A checkout without the tag: with every tag expected it is a failure, without it the check is left to another.
    repo.git(["tag", "-d", "v0.2.0"]);
    expect(checkOwnRelease(repo.root, ENV)).toEqual({ ok: false, lines: ["release.json names 0.2.0, and the tag v0.2.0 isn't here."] });
    expect(ownReleaseProblems(repo.root, repo.git, { env: ENV })).toEqual({ version: "0.2.0", checked: false, problems: [] });
    // And a new release stops on it.
    repo.write("z.txt", "z\n");
    repo.commit("Z");
    repo.push();
    expect(stops(() => run(repo, { hub: computed(repo), version: "0.3.0" })).message).toMatch(/release\.json names 0\.2\.0, and the tag v0\.2\.0 isn't here/);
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
    // One step holds it, and that step starts the script and nothing else (the script hands it to no program).
    const steps = job("release").split(/\n {6}- name: /).slice(1);
    const holding = steps.filter((step) => step.includes("FUOBE_RELEASE_KEY"));
    expect(holding).toHaveLength(1);
    const commands = holding[0].slice(holding[0].indexOf("run: |")).split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).toMatch(/^(if \[ "\$SCHEDULED" = "true" \]; then|else|fi|node scripts\/release\.mjs .*)$/);
    expect(steps.some((step) => step.includes("git config user.name") && !step.includes("secrets."))).toBe(true);
  });

  it("passes what was typed as values, runs the script with no packages installed, and pins its actions", () => {
    for (const line of text.split("\n").filter((l) => /^\s+(run:|node |git |if |echo )/.test(l))) expect(line, line).not.toContain("${{");
    expect(text).not.toMatch(/pnpm install|npm install|npm ci/);
    for (const use of text.match(/uses: .*/g) ?? []) expect(use).toMatch(/@[0-9a-f]{40} # v\d/);
    expect(job("dry-run")).toContain("--dry-run");
    expect(job("release")).toContain("node scripts/release.mjs --scheduled");
  });

  it("may start the deploy of main, which runs for a push or for a run by hand on main with deploy ticked", () => {
    expect(job("release")).toMatch(/permissions:\n\s+contents: write\n\s+actions: write/);
    expect(job("dry-run")).toMatch(/permissions:\n\s+contents: read\n\s+actions: read/);
    const deploy = fs.readFileSync(path.resolve(__dirname, "..", ".github", "workflows", "deploy.yml"), "utf8").replace(/\r\n/g, "\n");
    expect(deploy).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+deploy:[\s\S]*?type: boolean\n\s+default: false/);
    expect(deploy).toContain("(github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.deploy)) &&\n      github.ref == 'refs/heads/main' && github.repository == 'workingprototype/Fuobe'");
    // The old-apps job, which has every tag, checks the last release's own files.
    expect(deploy).toContain("run: node scripts/release.mjs --check");
  });

  it("the runs that deploy share one group, and no other run is in it", () => {
    const deploy = fs.readFileSync(path.resolve(__dirname, "..", ".github", "workflows", "deploy.yml"), "utf8").replace(/\r\n/g, "\n");
    const group = /\nconcurrency:\n {2}group: \$\{\{ (.*) \}\}\n {2}cancel-in-progress: true\n/.exec(deploy)?.[1] ?? "";
    expect(group).toBe("github.ref == 'refs/heads/main' && (github.event_name == 'push' || inputs.deploy) && 'build-and-deploy-main' || format('build-only-{0}', github.ref)");
    // Worked out as GitHub does (a && b || c), for each kind of run.
    const groupOf = (run: { event: string; ref: string; deploy?: boolean }) =>
      (run.ref === "refs/heads/main" && (run.event === "push" || !!run.deploy) && "build-and-deploy-main") || `build-only-${run.ref}`;
    const push = groupOf({ event: "push", ref: "refs/heads/main" });
    const released = groupOf({ event: "workflow_dispatch", ref: "refs/heads/main", deploy: true });
    const byHand = groupOf({ event: "workflow_dispatch", ref: "refs/heads/main", deploy: false });
    const branch = groupOf({ event: "workflow_dispatch", ref: "refs/heads/next", deploy: true });
    // A release's deploy and a push's take each other's place, in the order of their commits.
    expect(released).toBe(push);
    // A run by hand with "deploy" not ticked, on main or a branch, can't cancel either of them.
    expect(byHand).not.toBe(released);
    expect(branch).not.toBe(released);
    expect(new Set([byHand, branch]).size).toBe(2);
    // The same rule decides which runs deliver: the deploy job's own condition.
    expect(deploy).toContain("(github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.deploy)) &&\n      github.ref == 'refs/heads/main'");
    expect(deploy).not.toContain("build-and-deploy-${{ github.event_name }}");
  });
});

describe("this repository's own release files", () => {
  const root = path.resolve(__dirname, "..");
  const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : null);

  it("release-keys.pub holds only lines that read, and the list of its changes reads", () => {
    const keysFile = read(KEYS_FILE);
    expect(keysFile).not.toBeNull();
    const keys = parseKeys(keysFile);
    const lines = keysFile!.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
    expect(lines).toHaveLength(keys.length);
    const changes = read(KEY_CHANGES_FILE);
    if (changes !== null) expect(parseKeyChanges(JSON.parse(changes))).not.toBeNull();
  });

  it("a release.json that is here checks against the keys and the files of its own tag, not today's list", () => {
    // A checkout without the tag (a shallow one) leaves it to one that has it: the old-apps job runs the same
    // check with every tag (node scripts/release.mjs --check).
    const found = ownReleaseProblems(root, gitIn(root));
    expect(found.problems).toEqual([]);
    if (found.version) expect(found.version).toBe(JSON.parse(read("package.json")!).version);
    if (found.version === null) expect(checkOwnRelease(root)).toEqual({ ok: true, lines: ["No release yet."] });
  });
});
