import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { KEY_CHANGES_FILE, KEYS_FILE, keysStatement, keysText, newKeyPair, privateKeyOf, RELEASE_FILE, releaseText, SIGNATURE_FILE, signText } from "../scripts/lib/release.mjs";
import { tempDir } from "./helpers/temp-dir";

/**
 * Updates, both sides in one process: the install that asks (src/server/update-check.ts) and the Fuobe that answers
 * (GET /api/v1/site, src/server/update-offers.ts). The asker's fetch is the answering route itself, so nothing leaves
 * the process. Every key is made here and kept in memory.
 */

const jar = { set: vi.fn(), delete: vi.fn(), get: vi.fn() };
vi.mock("next/headers", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/headers")>()), cookies: async () => jar }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
// The asker and the Fuobe that answers are one process here. The asker is an install nobody else runs on: one that
// others run on asks nobody (tests/remote-off.test.ts).
vi.mock("@/server/serves-others", () => ({ servesOthers: () => false }));

const dir = tempDir("fuobe-updates-");
const files = tempDir("fuobe-updates-release-");
process.env.FUOBE_DATA_DIR = dir;
process.env.FUOBE_RELEASE_DIR = files;
process.env.COMFYUI_URL = "http://127.0.0.1:9";
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
for (const k of ["FUOBE_PASSWORD", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS", "FUOBE_HOSTED_RUNS", "FUOBE_BILLING_URL"]) delete process.env[k];

// A name on a private network: plain http is taken for no other.
const HOST = "http://host.lan:3471";

const auth = await import("@/server/auth");
const admin = await import("@/server/admin-tokens");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const { getSetting, setSetting } = await import("@/server/settings");
const version = await import("@/server/app-version");
const { knownUpdateId, updateId } = await import("@/server/update-id");
const trust = await import("@/server/release-trust");
const { remoteUrl } = await import("@/server/remote-url");
const check = await import("@/server/update-check");
const offers = await import("@/server/update-offers");
const { proxy } = await import("@/proxy");
const site = await import("@/app/api/v1/site/route");
const installsRoute = await import("@/app/api/admin/apps/installs/route");
const settingsRoute = await import("@/app/api/admin/site/updates/route");
const updateRoute = await import("@/app/api/update/route");
const versionRoute = await import("@/app/api/version/route");

const ROOT = path.resolve(__dirname, "..");
const OWN = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version as string;
const [major, minor] = OWN.split(".").map(Number);
const NEWER = `${major}.${minor + 1}.0`;
const OLDER = "0.0.1";

const pair = () => {
  const p = newKeyPair();
  return { ...p, sign: (text: string) => signText(text, privateKeyOf(p.secret)) };
};
const working = pair();
const spare = pair();
const stranger = pair();

const releaseOf = (v: string) =>
  releaseText({ version: v, commit: "c".repeat(40), date: "2026-01-31T09:00:00Z", node: "22.0.0", pnpm: "10.34.9", database: false, notes: ["Sign in from your own Fuobe.", "Your library on every device.", "One press to update."], minFrom: "0.0.1", packageSha256: "d".repeat(64), filesSha256: "e".repeat(64) });

/** What the files of the install hold: the answering side reads release.json, the asking side release-keys.pub. */
function setFiles(o: { release?: string | null; signature?: string | null; trusted?: string[]; changes?: unknown } = {}) {
  const write = (name: string, text: string | null | undefined) => (text == null ? fs.rmSync(path.join(files, name), { force: true }) : fs.writeFileSync(path.join(files, name), text));
  const release = o.release === undefined ? releaseOf(NEWER) : o.release;
  write(RELEASE_FILE, release);
  write(SIGNATURE_FILE, o.signature === undefined ? (release ? `${working.sign(release)}\n` : null) : o.signature);
  write(KEYS_FILE, keysText((o.trusted ?? [working.key, spare.key]).map((key, i) => ({ name: `key-${i}`, key }))));
  write(KEY_CHANGES_FILE, o.changes === undefined ? null : JSON.stringify(o.changes));
  version.forgetAppFiles();
}

/**
 * The asker's fetch: the answering Fuobe's own route. Every request is written down. Both sides share this process's
 * settings, so the asker's own id is put away while the other side answers: it is another install's.
 */
const sent: Request[] = [];
const viaRoute: typeof fetch = async (input, init) => {
  const request = new Request(input as string, { ...init, headers: { ...(init?.headers as Record<string, string>), host: "host.lan:3471" } });
  sent.push(request.clone());
  db().prepare("UPDATE settings SET key = 'asker.update.id' WHERE key = 'update.id'").run();
  try {
    return await site.GET(request);
  } finally {
    db().prepare("UPDATE settings SET key = 'update.id' WHERE key = 'asker.update.id'").run();
  }
};
const ask = (o: Parameters<typeof check.checkForUpdate>[0] = {}) => check.checkForUpdate({ fetch: viaRoute, changed: async () => false, ...o });
const siteGet = (query = "") => site.GET(new Request(`${HOST}/api/v1/site${query}`, { headers: { host: "host.lan:3471" } }));
const rows = () => db().prepare("SELECT * FROM app_installs ORDER BY install_id").all() as { install_id: string; version: string; changed: number; first_asked: number; last_asked: number }[];

const req = (url: string, o: { method?: string; token?: string; cookie?: string; body?: unknown } = {}) =>
  new NextRequest(`http://localhost:3000${url}`, {
    method: o.method ?? "GET",
    headers: {
      ...(o.token && { authorization: `Bearer ${o.token}` }),
      ...(o.cookie && { cookie: `${auth.SESSION_COOKIE}=${o.cookie}` }),
      ...(o.body !== undefined && { "content-type": "application/json" }),
    },
    ...(o.body !== undefined && { body: JSON.stringify(o.body) }),
  });
const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";
let n = 0;
const make = (scopes: (typeof admin.SCOPES)[number][]) => admin.createAdminToken({ name: `updates ${++n}`, scopes, expiresInDays: null }).token;
const audits = (action: string) => db().prepare("SELECT * FROM admin_audit WHERE action = ? ORDER BY id").all(action) as { actor: string; detail_json: string | null; status: number }[];

let owner = "";
let account = "";
beforeAll(() => {
  auth.setPassword("install password");
  owner = auth.createSession().value;
  account = auth.createSession(auth.createAccount("updates@example.com", "long enough").id).value;
});
beforeEach(() => {
  resetRates();
  admin.revokeAllAdminTokens();
  sent.length = 0;
  process.env.FUOBE_REMOTE_URL = HOST;
  setFiles();
  globalThis.__fuobeLinkSite?.clear();
  // The table is made when it is first used.
  offers.clearOldInstalls(0);
  db().prepare("DELETE FROM app_installs").run();
  db().prepare("DELETE FROM settings WHERE key LIKE 'update.%'").run();
  setSetting("updatesTell", "", { audited: true });
  setSetting("updatesShare", "", { audited: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  check.stopUpdateCheck();
});
afterAll(() => {
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_RELEASE_DIR", "FUOBE_REMOTE_URL"]) delete process.env[k];
});

describe("the app knows its version", () => {
  it("its version is package.json's and its commit is the checkout's, and /api/version says both", async () => {
    expect(version.appVersion()).toBe(OWN);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(version.appCommit(Date.now() + 60_000)).toBe(head);
    const body = await (await versionRoute.GET()).json();
    expect(body).toMatchObject({ version: OWN, commit: head });
    expect("build" in body).toBe(true);
    // Open to everyone, as before.
    expect(passed(proxy(req("/api/version")))).toBe(true);
  });

  it("whether its files were changed is read without writing to the checkout: a git command of the person's is never in its way", async () => {
    const repo = tempDir("fuobe-updates-repo-");
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(repo, "no-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
    git("init", "--quiet", "-b", "main");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    git("add", "-A");
    git("commit", "--quiet", "-m", "Start");
    const index = () => fs.readFileSync(path.join(repo, ".git", "index")).toString("base64");
    /** The file is written again with the same words: what git remembers of it is out of date. */
    const touch = () => {
      const later = new Date(Date.now() + 60_000 * (1 + Math.floor(Math.random() * 1000)));
      fs.utimesSync(path.join(repo, "a.txt"), later, later);
    };

    expect(await version.treeChanged(repo)).toBe(false);
    touch();
    const before = index();
    expect(await version.treeChanged(repo)).toBe(false);
    // It took no lock and wrote nothing: git's own file is as it was.
    expect(index()).toBe(before);
    expect(fs.existsSync(path.join(repo, ".git", "index.lock"))).toBe(false);
    // The same question asked the usual way does write it (so this test would see the difference).
    git("status", "--porcelain", "--untracked-files=no");
    expect(index()).not.toBe(before);

    fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
    expect(await version.treeChanged(repo)).toBe(true);
    // A folder that is no checkout: git can't say, so it isn't called changed.
    expect(await version.treeChanged(tempDir("fuobe-updates-no-repo-"))).toBe(false);
  });

  it("an install with its files in another folder reads its version there", () => {
    fs.writeFileSync(path.join(files, "package.json"), JSON.stringify({ version: "7.8.9" }));
    version.forgetAppFiles();
    expect(version.appVersion()).toBe("7.8.9");
    fs.rmSync(path.join(files, "package.json"));
    version.forgetAppFiles();
    expect(version.appVersion()).toBe(OWN);
  });
});

/**
 * An install id as a linked app's calls would carry it, put where one is kept (a file of the data folder, and a
 * setting): the check for a newer version must never send it.
 */
const INSTALL_ID = "ab12".repeat(8);
function plantInstallId() {
  fs.writeFileSync(path.join(dir, "install.id"), `${INSTALL_ID}\n`);
  db().prepare("INSERT INTO settings (key, value) VALUES ('install.id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(INSTALL_ID);
}

describe("the id it asks with and the linked Fuobe", () => {
  it("the id it asks for the newest version with is its own: random, made at the first ask, kept, and not worked out from an install id", () => {
    plantInstallId();
    expect(knownUpdateId()).toBeNull();
    const id = updateId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(updateId()).toBe(id);
    expect(knownUpdateId()).toBe(id);
    expect(id).not.toBe(INSTALL_ID);
    // A new one is as random as the first: nothing ties it to the install id, which stays as it was.
    db().prepare("DELETE FROM settings WHERE key = 'update.id'").run();
    expect(updateId()).not.toBe(id);
    expect(db().prepare("SELECT value FROM settings WHERE key = 'install.id'").get()).toEqual({ value: INSTALL_ID });
    // The part that makes it reads no install id at all.
    expect(fs.readFileSync(path.join(ROOT, "src/server/update-id.ts"), "utf8")).not.toMatch(/install\.id|install-id|installId/);
    expect(fs.readFileSync(path.join(ROOT, "src/server/update-check.ts"), "utf8")).not.toMatch(/install\.id|install-id|installId/);
  });

  it("the address is an origin; empty, or this install's own, means off", () => {
    process.env.FUOBE_REMOTE_URL = "https://Example.com/some/page?x=1";
    expect(remoteUrl()).toBe("https://example.com");
    process.env.FUOBE_REMOTE_URL = "http://localhost:3471/";
    expect(remoteUrl()).toBe("http://localhost:3471");
    for (const off of ["", "  ", "not an address", "ftp://example.com", "https://user:pass@example.com"]) {
      process.env.FUOBE_REMOTE_URL = off;
      expect(remoteUrl(), off).toBeNull();
    }
    // Not set at all, on an install that runs as a server: the default.
    delete process.env.FUOBE_REMOTE_URL;
    vi.stubEnv("NODE_ENV", "production");
    expect(remoteUrl()).toBe("https://fuobe.com");
    // An install never asks itself.
    process.env.FUOBE_ALLOWED_ORIGINS = "https://fuobe.com, studio.lan:3000";
    expect(remoteUrl()).toBeNull();
    process.env.FUOBE_REMOTE_URL = "https://www.fuobe.com";
    expect(remoteUrl()).toBeNull();
    process.env.FUOBE_REMOTE_URL = "http://studio.lan:3000";
    expect(remoteUrl()).toBeNull();
    process.env.FUOBE_REMOTE_URL = "https://other.example.com";
    expect(remoteUrl()).toBe("https://other.example.com");
    delete process.env.FUOBE_ALLOWED_ORIGINS;
  });

  it("with the setting not there at all, a server started for development or by a test links to no Fuobe and sends nothing", async () => {
    delete process.env.FUOBE_REMOTE_URL;
    const real = vi.spyOn(globalThis, "fetch");
    try {
      for (const mode of ["development", "test", ""]) {
        vi.stubEnv("NODE_ENV", mode);
        expect(remoteUrl(), mode).toBeNull();
        // The check itself, with the fetch every server uses: it is never reached.
        expect(await check.checkForUpdate(), mode).toBe("off");
        expect(check.updateState().asks, mode).toBe(false);
      }
      expect(real).not.toHaveBeenCalled();
      // Nothing was made or written for a question nobody is asked.
      expect(knownUpdateId()).toBeNull();
      expect(db().prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'update.%'").get()).toEqual({ n: 0 });
      // Told one, it links to it, in any mode.
      process.env.FUOBE_REMOTE_URL = "http://localhost:3471";
      expect(remoteUrl()).toBe("http://localhost:3471");
      // And the same install run as a server has the default.
      delete process.env.FUOBE_REMOTE_URL;
      vi.stubEnv("NODE_ENV", "production");
      expect(remoteUrl()).toBe("https://fuobe.com");
    } finally {
      real.mockRestore();
    }
  });
});

describe("the check", () => {
  it("asks with its version, the id it made for this question and whether its files were changed, and nothing else", async () => {
    plantInstallId();
    expect(await ask()).toBe("newer");
    expect(sent).toHaveLength(1);
    const url = new URL(sent[0].url);
    expect(`${url.origin}${url.pathname}`).toBe(`${HOST}/api/v1/site`);
    expect([...url.searchParams.keys()]).toEqual(["v", "install", "changed"]);
    expect(Object.fromEntries(url.searchParams)).toEqual({ v: OWN, install: updateId(), changed: "0" });
    // The id a linked app's calls carry is not sent.
    expect(sent[0].url).not.toContain(INSTALL_ID);
    expect(sent[0].method).toBe("GET");
    // No account, cookie or token goes with it, and it follows no redirect.
    expect([...sent[0].headers.keys()].sort()).toEqual(["accept", "host"]);
    expect(sent[0].redirect).toBe("error");
    expect(check.updateState()).toMatchObject({ version: OWN, asks: true, newest: { version: NEWER, notes: ["Sign in from your own Fuobe.", "Your library on every device.", "One press to update."], database: false, minFrom: "0.0.1" } });
    expect(check.updateState().askedAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it("over a real connection it sends the three things in the address and nothing of its own: no cookie, token, account or install id", async () => {
    plantInstallId();
    const seen: { url: string; method: string; headers: http.IncomingHttpHeaders }[] = [];
    const server = http.createServer((q, r) => {
      seen.push({ url: q.url ?? "", method: q.method ?? "", headers: q.headers });
      r.setHeader("content-type", "application/json");
      r.end(JSON.stringify({ api: ["v1"], linking: true, signIn: [] }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    process.env.FUOBE_REMOTE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      // The real fetch, with nothing of the test's in between.
      expect(await check.checkForUpdate({ changed: async () => true })).toBe("current");
    } finally {
      await new Promise((done) => server.close(done));
    }
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe("GET");
    expect(seen[0].url).toBe(`/api/v1/site?v=${OWN}&install=${updateId()}&changed=1`);
    // Only what every fetch sends, the accept line, and the two lines that ask for an answer no cache kept.
    const plain = ["accept", "accept-encoding", "accept-language", "cache-control", "connection", "host", "pragma", "sec-fetch-mode", "user-agent"];
    for (const name of Object.keys(seen[0].headers)) expect(plain, name).toContain(name);
    expect(seen[0].headers.accept).toBe("application/json");
    for (const name of ["cookie", "authorization", "referer", "origin", "x-fuobe-install", "from"]) expect(seen[0].headers[name], name).toBeUndefined();
    // The program's name, with no version of Fuobe, folder or machine in it.
    expect(String(seen[0].headers["user-agent"] ?? "")).toMatch(/^(node|undici)?$/);
    const all = JSON.stringify(seen[0]);
    for (const own of [INSTALL_ID, "updates@example.com", dir, files, ROOT]) expect(all).not.toContain(own);
  });

  it("the changed flag is 1 for an install whose files differ from its commit", async () => {
    await ask({ changed: async () => true });
    expect(new URL(sent[0].url).searchParams.get("changed")).toBe("1");
    expect(rows()).toMatchObject([{ install_id: updateId(), version: OWN, changed: 1 }]);
    await ask({ changed: async () => false });
    expect(rows()).toMatchObject([{ changed: 0 }]);
  });

  it("believes a release signed by the working key or the spare", async () => {
    const text = releaseOf(NEWER);
    setFiles({ release: text, signature: spare.sign(text) });
    expect(await ask()).toBe("newer");
    expect(check.newerRelease()?.version).toBe(NEWER);
  });

  it("ignores an answer signed by another key, with a changed file or with no signature: what it knew stays", async () => {
    const text = releaseOf(NEWER);
    const cases: [string, Parameters<typeof setFiles>[0]][] = [
      ["another key", { release: text, signature: stranger.sign(text) }],
      ["a changed file", { release: text.replace("One press", "Two presses"), signature: working.sign(text) }],
      ["a signature that isn't one", { release: text, signature: "hello" }],
      ["no key trusted here", { trusted: [] }],
    ];
    for (const [name, files_] of cases) {
      setFiles(files_);
      expect(await ask(), name).toBe("ignored");
      expect(check.newerRelease(), name).toBeNull();
      expect(check.updateState().newest, name).toBeUndefined();
    }
    // An answer whose release came with no signature at all.
    const noSignature: typeof fetch = async () => Response.json({ api: ["v1"], linking: true, signIn: [], newest: { release: text } });
    expect(await ask({ fetch: noSignature })).toBe("ignored");
    // It knew of a newer version before: an answer it doesn't believe changes nothing.
    setFiles();
    expect(await ask()).toBe("newer");
    setFiles({ release: releaseOf(`${major}.${minor + 2}.0`), signature: stranger.sign(releaseOf(`${major}.${minor + 2}.0`)) });
    expect(await ask()).toBe("ignored");
    expect(check.newerRelease()?.version).toBe(NEWER);
  });

  it("a new list of keys signed by a trusted key is followed; one signed by an unknown key is not", async () => {
    const next = pair();
    const text = releaseOf(NEWER);
    const signed = { keys: [next.key, spare.key], signature: spare.sign(keysStatement(1, [next.key, spare.key])) };
    const forged = { keys: [stranger.key], signature: stranger.sign(keysStatement(1, [stranger.key])) };
    // The answering Fuobe holds the change; the asker still trusts the old list.
    const answer = (keys: unknown, by: ReturnType<typeof pair>): typeof fetch => async () => Response.json({ api: ["v1"], linking: true, signIn: [], newest: { release: text, signature: by.sign(text), keys } });
    expect(await ask({ fetch: answer([signed], next) })).toBe("newer");
    expect(check.newerRelease()?.version).toBe(NEWER);
    db().prepare("DELETE FROM settings WHERE key LIKE 'update.%'").run();
    expect(await ask({ fetch: answer([forged], stranger) })).toBe("ignored");
    expect(await ask({ fetch: answer(undefined, next) })).toBe("ignored");
    expect(check.newerRelease()).toBeNull();
  });

  it("keeps the changes of the trusted keys it checked: an answer that leaves them out, or puts another in their place, is not believed", async () => {
    const next = pair();
    const thief = pair();
    const text = releaseOf(NEWER);
    const later = releaseOf(`${major}.${minor + 2}.0`);
    const change = { keys: [next.key, spare.key], signature: spare.sign(keysStatement(1, [next.key, spare.key])) };
    /** The working key leaked: its holder signs another first change, to a list of their own. */
    const competing = { keys: [thief.key], signature: working.sign(keysStatement(1, [thief.key])) };
    const answer = (keys: unknown, by: ReturnType<typeof pair>, release = text): typeof fetch => async () => Response.json({ api: ["v1"], linking: true, signIn: [], newest: { release, signature: by.sign(release), keys } });
    const kept = () => (db().prepare("SELECT value FROM settings WHERE key = 'update.keyChanges'").get() as { value: string } | undefined)?.value ?? null;

    // Before it ever read the change it believes the working key, as its files say.
    expect(await ask({ fetch: answer(undefined, working) })).toBe("newer");
    expect(kept()).toBeNull();
    // It reads the change, signed by the spare, and keeps it.
    expect(await ask({ fetch: answer([change], next) })).toBe("newer");
    expect(JSON.parse(kept()!)).toEqual([change]);
    expect(trust.keyState()).toMatchObject({ keys: [working.key, spare.key], own: [], known: [change] });

    // From now on the key that was taken away is not believed: with the change left out, with the change, or with
    // another change in its place. What the install knew stays as it was.
    expect(await ask({ fetch: answer(undefined, working, later) })).toBe("ignored");
    expect(await ask({ fetch: answer(undefined, next, later) })).toBe("ignored");
    expect(await ask({ fetch: answer([change], working, later) })).toBe("ignored");
    expect(await ask({ fetch: answer([competing], thief, later) })).toBe("ignored");
    expect(await ask({ fetch: answer([competing, change], thief, later) })).toBe("ignored");
    expect(check.newerRelease()?.version).toBe(NEWER);
    expect(JSON.parse(kept()!)).toEqual([change]);

    // The new key, with the change beside it, is believed. So is a longer list that goes on from the kept one.
    expect(await ask({ fetch: answer([change], next, later) })).toBe("newer");
    const last = pair();
    const second = { keys: [last.key, spare.key], signature: next.sign(keysStatement(2, [last.key, spare.key])) };
    expect(await ask({ fetch: answer([change, second], last, later) })).toBe("newer");
    expect(JSON.parse(kept()!)).toEqual([change, second]);
    // A shorter list than the kept one is not, though it was right once.
    expect(await ask({ fetch: answer([change], next, later) })).toBe("ignored");
    expect(JSON.parse(kept()!)).toEqual([change, second]);

    // It is kept with the install's settings: a server that starts again reads it there.
    version.forgetAppFiles();
    expect(trust.keyState().known).toEqual([change, second]);

    // The install's own files now hold both changes (it was updated): the copy is put away, the files stand.
    setFiles({ trusted: [last.key, spare.key], changes: [change, second] });
    expect(trust.believeRelease({ release: later, signature: last.sign(later), keys: [change, second] })?.version).toBe(`${major}.${minor + 2}.0`);
    expect(kept()).toBeNull();
    expect(trust.believeRelease({ release: later, signature: last.sign(later) })).toBeNull();
    expect(trust.believeRelease({ release: later, signature: last.sign(later), keys: [competing, second] })).toBeNull();
  });

  it("a version that isn't newer than its own is nothing new, and what it knew is put away", async () => {
    expect(await ask()).toBe("newer");
    for (const v of [OWN, OLDER]) {
      setFiles({ release: releaseOf(v) });
      expect(await ask(), v).toBe("current");
      expect(check.updateState().newest, v).toBeUndefined();
    }
    // An install that has since moved to the version it heard of no longer shows it.
    setFiles();
    expect(await ask()).toBe("newer");
    fs.writeFileSync(path.join(files, "package.json"), JSON.stringify({ version: NEWER }));
    version.forgetAppFiles();
    expect(check.updateState().newest).toBeUndefined();
    fs.rmSync(path.join(files, "package.json"));
  });

  it("no answer: nothing changes, nothing is said, and it asks again the next day", async () => {
    expect(await ask()).toBe("newer");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const none: [string, typeof fetch][] = [
      ["a server that is down", async () => Promise.reject(new TypeError("fetch failed"))],
      ["a 500", async () => new Response("oops", { status: 500 })],
      ["a 404", async () => Response.json({ error: "Linking apps isn't available here.", code: "not-here" }, { status: 404 })],
      ["a 429", async () => Response.json({ error: "x", code: "too-many" }, { status: 429 })],
      ["words that aren't JSON", async () => new Response("<html>hello</html>")],
      ["a list", async () => Response.json([1, 2])],
      ["an answer far too long", async () => new Response("x".repeat(300_000))],
    ];
    for (const [name, fetch_] of none) {
      expect(await ask({ fetch: fetch_ }), name).toBe("no-answer");
      expect(check.newerRelease()?.version, name).toBe(NEWER);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("an install with no linked Fuobe asks nobody and shows nothing", async () => {
    expect(await ask()).toBe("newer");
    sent.length = 0;
    process.env.FUOBE_REMOTE_URL = "";
    const never = vi.fn(viaRoute);
    expect(await ask({ fetch: never })).toBe("off");
    expect(never).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(check.updateState()).toEqual({ version: OWN, commit: version.appCommit(), asks: false });
  });

  it("runs a few seconds after the server starts, then once a day", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => "current");
    check.ensureUpdateCheck(run);
    check.ensureUpdateCheck(run);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(23 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2 * 24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(4);
    // A check that fails doesn't stop the next one.
    run.mockRejectedValueOnce(new Error("down"));
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(6);
    check.stopUpdateCheck();
    await vi.advanceTimersByTimeAsync(3 * 24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(6);
  });
});

describe("a server that starts again", () => {
  it("doesn't ask at its start within the hour of its last ask, answered or not; the daily ask still runs", async () => {
    expect(check.triedLately()).toBe(false);
    expect(await ask()).toBe("newer");
    expect(check.triedLately()).toBe(true);
    expect(check.triedLately(Date.now() + 59 * 60_000)).toBe(true);
    expect(check.triedLately(Date.now() + 61 * 60_000)).toBe(false);
    // A try that got no answer counts too: a server that keeps starting again asks once.
    db().prepare("DELETE FROM settings WHERE key LIKE 'update.%'").run();
    expect(await ask({ fetch: async () => Promise.reject(new TypeError("fetch failed")) })).toBe("no-answer");
    expect(check.triedLately()).toBe(true);

    vi.useFakeTimers();
    const run = vi.fn(async () => "current");
    check.ensureUpdateCheck(run);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(1);
    check.stopUpdateCheck();
    // More than an hour after the last try, the start asks again.
    check.ensureUpdateCheck(run);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("serving the check", () => {
  it("an app that sends none of the three gets the answer it got before", async () => {
    const plain = await siteGet();
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe("public, max-age=60");
    expect(Object.keys(await plain.json()).sort()).toEqual(["api", "linking", "signIn"]);
    // Parameters that aren't a check change nothing either.
    for (const q of ["?install=abcdefgh12345678", "?changed=1", "?v=banana", "?v=1.2", "?v="]) {
      const r = await siteGet(q);
      expect(Object.keys(await r.json()).sort(), q).toEqual(["api", "linking", "signIn"]);
      expect(r.headers.get("cache-control"), q).toBe("public, max-age=60");
    }
    expect(rows()).toEqual([]);
  });

  it("answers a check with its own release.json and signature, kept by no cache", async () => {
    const r = await siteGet(`?v=${OWN}&install=install-aaaa-1111&changed=0`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["api", "appVersion", "linking", "newest", "signIn"]);
    expect(body.appVersion).toBe(NEWER);
    expect(body.newest).toEqual({ release: releaseOf(NEWER), signature: working.sign(releaseOf(NEWER)) });
    // With a signed change of the trusted keys in its files, the answer carries it.
    const change = { keys: [working.key], signature: spare.sign(keysStatement(1, [working.key])) };
    setFiles({ changes: [change] });
    expect((await (await siteGet(`?v=${OWN}&install=install-aaaa-1111`)).json()).newest.keys).toEqual([change]);
  });

  it("before its first release it has nothing to say of versions", async () => {
    setFiles({ release: null });
    const body = await (await siteGet(`?v=${OWN}&install=install-aaaa-1111`)).json();
    expect(Object.keys(body).sort()).toEqual(["api", "linking", "signIn"]);
    expect(rows()).toHaveLength(1);
  });

  it("keeps one row per install id: its version, changed or not, first and last asked, and nothing else", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-01T10:00:00Z"), toFake: ["Date"] });
    await siteGet("?v=0.1.0&install=install-aaaa-1111&changed=0");
    vi.setSystemTime(new Date("2026-03-02T10:00:00Z"));
    await siteGet("?v=0.2.0&install=install-aaaa-1111&changed=1");
    await siteGet("?v=0.1.0&install=install-bbbb-2222");
    expect(rows()).toEqual([
      { install_id: "install-aaaa-1111", version: "0.2.0", changed: 1, first_asked: Date.parse("2026-03-01T10:00:00Z"), last_asked: Date.parse("2026-03-02T10:00:00Z") },
      { install_id: "install-bbbb-2222", version: "0.1.0", changed: 0, first_asked: Date.parse("2026-03-02T10:00:00Z"), last_asked: Date.parse("2026-03-02T10:00:00Z") },
    ]);
    const columns = (db().prepare("PRAGMA table_info(app_installs)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(["install_id", "version", "changed", "first_asked", "last_asked"]);
  });

  it("an install id is a short opaque string: one that isn't is answered and not written down", async () => {
    const bad = ["short", "has space here", "x".repeat(65), "<script>alert(1)</script>", "../../etc/passwd", "a'; DROP TABLE app_installs;--", "%00%00%00%00%00%00%00%00"];
    for (const id of bad) {
      const r = await siteGet(`?v=${OWN}&install=${encodeURIComponent(id)}`);
      expect(r.status, id).toBe(200);
    }
    expect(rows()).toEqual([]);
    await siteGet(`?v=${OWN}&install=${"a".repeat(64)}`);
    await siteGet(`?v=${OWN}&install=${encodeURIComponent("Ab0._+:-x")}`);
    expect(rows().map((r) => r.install_id)).toEqual(["Ab0._+:-x", "a".repeat(64)]);
  });

  it("the check is rate limited, apart from the plain read", async () => {
    let last = 200;
    let count = 0;
    while (last === 200 && count < 400) {
      last = (await siteGet(`?v=${OWN}&install=install-aaaa-1111`)).status;
      count++;
    }
    expect(last).toBe(429);
    // No trusted proxy here: one budget for everyone, ten times a visitor's 30 a minute.
    expect(count).toBe(301);
    expect((await siteGet()).status).toBe(200);
  });

  it("at its ceiling a new id takes the place of the row that asked longest ago: the rows never grow, and never freeze", async () => {
    // A full table: row i last asked at time i, so bulk-install-1 asked longest ago.
    db().exec(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < ${offers.MAX_INSTALLS})
      INSERT INTO app_installs SELECT 'bulk-install-' || i, '0.1.0', 0, i, i FROM c`);
    const has = (id: string) => !!db().prepare("SELECT 1 FROM app_installs WHERE install_id = ?").get(id);
    const count = () => (db().prepare("SELECT COUNT(*) AS n FROM app_installs").get() as { n: number }).n;
    const r = await siteGet(`?v=${OWN}&install=install-new-0001`);
    expect(r.status).toBe(200);
    expect((await r.json()).appVersion).toBe(NEWER);
    expect(count()).toBe(offers.MAX_INSTALLS);
    expect(has("install-new-0001")).toBe(true);
    expect(has("bulk-install-1")).toBe(false);
    expect(has("bulk-install-2")).toBe(true);
    // One that is already there is brought up to date in its place, and so is no longer the oldest.
    await siteGet("?v=0.3.0&install=bulk-install-2");
    expect(db().prepare("SELECT version FROM app_installs WHERE install_id = 'bulk-install-2'").get()).toEqual({ version: "0.3.0" });
    await siteGet(`?v=${OWN}&install=install-new-0002`);
    expect(count()).toBe(offers.MAX_INSTALLS);
    expect(has("bulk-install-2")).toBe(true);
    expect(has("bulk-install-3")).toBe(false);
    // A table that somehow holds more than the ceiling comes back down to it.
    expect(offers.noteInstall({ version: "0.1.0", install: "install-new-0003", changed: false }, { max: offers.MAX_INSTALLS - 10 })).toBe(true);
    expect(count()).toBe(offers.MAX_INSTALLS - 10);
  });

  it("a caller adds only a few new ids a day, is still answered after that, and its known ids are still kept up to date", async () => {
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const from = (address: string, id: string, v = OWN) => site.GET(new Request(`${HOST}/api/v1/site?v=${v}&install=${id}`, { headers: { host: "host.lan:3471", "x-forwarded-for": address } }));
      for (let i = 0; i < offers.NEW_INSTALLS_A_DAY + 4; i++) {
        const r = await from("203.0.113.7", `install-flood-${String(i).padStart(4, "0")}`);
        expect(r.status).toBe(200);
        expect((await r.json()).appVersion).toBe(NEWER);
      }
      expect(rows().map((r) => r.install_id)).toEqual(Array.from({ length: offers.NEW_INSTALLS_A_DAY }, (_, i) => `install-flood-000${i}`));
      // An id it already added is still written to.
      await from("203.0.113.7", "install-flood-0000", "0.9.0");
      expect(rows()[0]).toMatchObject({ install_id: "install-flood-0000", version: "0.9.0" });
      // Another caller has its own count.
      await from("198.51.100.9", "install-other-0001");
      expect(rows().map((r) => r.install_id)).toContain("install-other-0001");
      // A day later the first caller may add again.
      vi.useFakeTimers({ now: Date.now() + 25 * 3_600_000, toFake: ["Date"] });
      await from("203.0.113.7", "install-flood-later");
      expect(rows().map((r) => r.install_id)).toContain("install-flood-later");
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  it("a Fuobe that asks itself is not written down and is told nothing of versions", async () => {
    const own = updateId();
    const r = await siteGet(`?v=${OWN}&install=${own}&changed=0`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=60");
    expect(Object.keys(await r.json()).sort()).toEqual(["api", "linking", "signIn"]);
    expect(rows()).toEqual([]);
    // Any other id is another install.
    await siteGet(`?v=${OWN}&install=${own.split("").reverse().join("")}`);
    expect(rows()).toHaveLength(1);
  });

  it("rows not seen for 90 days are cleared", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    const day = 86_400_000;
    offers.noteInstall({ version: "0.1.0", install: "install-old-0001", changed: false }, { now: now - 91 * day });
    offers.noteInstall({ version: "0.1.0", install: "install-edge-0002", changed: false }, { now: now - 90 * day + 1000 });
    offers.noteInstall({ version: "0.1.0", install: "install-back-0003", changed: false }, { now: now - 200 * day });
    offers.noteInstall({ version: "0.2.0", install: "install-back-0003", changed: false }, { now: now - day });
    expect(offers.clearOldInstalls(now)).toBe(1);
    expect(rows().map((r) => r.install_id)).toEqual(["install-back-0003", "install-edge-0002"]);
    // The daily sweep does the same from the server's start.
    offers.noteInstall({ version: "0.1.0", install: "install-old-0004", changed: false }, { now: Date.now() - 91 * day });
    globalThis.__fuobeInstallSweep = undefined;
    offers.ensureInstallSweep();
    offers.ensureInstallSweep();
    expect(rows().map((r) => r.install_id)).not.toContain("install-old-0004");
    clearInterval(globalThis.__fuobeInstallSweep!.timer);
    globalThis.__fuobeInstallSweep = undefined;
  });
});

describe("the update settings", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `install-${String(i).padStart(6, "0")}`);
  const told = async (id: string) => "newest" in (await (await siteGet(`?v=${OWN}&install=${id}`)).json());

  it("everyone is told by default", () => {
    expect(offers.updateSettings()).toEqual({ tell: true, share: 100 });
    expect(ids.every((id) => offers.inShare(id, 100))).toBe(true);
  });

  it("at 10 the same installs are always the ones told, and they stay in as the share grows", () => {
    const at = (share: number) => new Set(ids.filter((id) => offers.inShare(id, share)));
    const ten = at(10);
    expect(ten.size).toBeGreaterThan(140);
    expect(ten.size).toBeLessThan(260);
    expect(at(10)).toEqual(ten);
    const fifty = at(50);
    expect([...ten].every((id) => fifty.has(id))).toBe(true);
    expect(fifty.size).toBeGreaterThan(900);
    expect(fifty.size).toBeLessThan(1100);
    expect([...fifty].every((id) => at(99).has(id))).toBe(true);
    expect(at(0).size).toBe(0);
    expect(at(1).size).toBeGreaterThan(0);
  });

  it("the answer follows the share: the ones in get the release, the others the version they have", async () => {
    setSetting("updatesShare", "10");
    const sample = ids.slice(0, 60);
    resetRates();
    for (const id of sample) {
      const body = await (await siteGet(`?v=${OWN}&install=${id}`)).json();
      if (offers.inShare(id, 10)) expect(body, id).toMatchObject({ appVersion: NEWER, newest: { release: releaseOf(NEWER) } });
      else {
        expect(body.appVersion, id).toBe(OWN);
        expect("newest" in body, id).toBe(false);
      }
    }
    // Asked again, each gets the same answer.
    resetRates();
    for (const id of sample.slice(0, 20)) expect(await told(id), id).toBe(offers.inShare(id, 10));
    // A check with no install id is told only when everyone is.
    expect("newest" in (await (await siteGet(`?v=${OWN}`)).json())).toBe(false);
    setSetting("updatesShare", "100");
    expect("newest" in (await (await siteGet(`?v=${OWN}`)).json())).toBe(true);
  });

  it("at 0, or with the switch off, nobody is told: each answer names the version the asker has", async () => {
    for (const set of [() => setSetting("updatesShare", "0"), () => (setSetting("updatesShare", ""), setSetting("updatesTell", "off"))]) {
      set();
      resetRates();
      for (const id of ids.slice(0, 40)) {
        const body = await (await siteGet(`?v=0.0.7&install=${id}`)).json();
        expect(body.appVersion, id).toBe("0.0.7");
        expect("newest" in body, id).toBe(false);
      }
    }
    // The asker that knew of a newer version puts it away once it is no longer told.
    setSetting("updatesTell", "on");
    expect(await ask()).toBe("newer");
    setSetting("updatesTell", "off");
    expect(await ask()).toBe("current");
    expect(check.updateState().newest).toBeUndefined();
  });

  it("the share is a whole number from 0 to 100", () => {
    for (const bad of ["101", "-1", "1.5", "ten", "1000"]) expect(() => setSetting("updatesShare", bad), bad).toThrow(/whole number from 0 to 100/);
    expect(() => setSetting("updatesTell", "maybe")).toThrow();
    setSetting("updatesShare", "0");
    expect(offers.updateSettings()).toEqual({ tell: true, share: 0 });
    expect(JSON.parse(audits("settings.updates_share").at(-1)!.detail_json!)).toEqual({ before: "100", after: "0" });
  });
});

describe("the admin API", () => {
  const INSTALLS = "/api/admin/apps/installs";
  const SETTINGS = "/api/admin/site/updates";

  it("answers a guest 401 and an account 403 at the proxy, and lets the owner through", () => {
    for (const [url, methods] of [[INSTALLS, ["GET"]], [SETTINGS, ["GET", "PATCH"]], ["/api/update", ["GET"]]] as const) {
      for (const method of methods) {
        expect(proxy(req(url, { method })).status, `${method} ${url}`).toBe(401);
        expect(proxy(req(url, { method, cookie: account })).status, `${method} ${url}`).toBe(403);
        expect(passed(proxy(req(url, { method, cookie: owner }))), `${method} ${url}`).toBe(true);
      }
    }
  });

  it("the installs: counts by version and by day, and the rows a page at a time", async () => {
    const day = (d: string) => Date.parse(`${d}T12:00:00Z`);
    offers.noteInstall({ version: "0.1.0", install: "install-aaaa-1111", changed: false }, { now: day("2026-03-01") });
    offers.noteInstall({ version: "0.2.0", install: "install-aaaa-1111", changed: true }, { now: day("2026-03-03") });
    offers.noteInstall({ version: "0.2.0", install: "install-bbbb-2222", changed: false }, { now: day("2026-03-02") });
    offers.noteInstall({ version: "0.10.0", install: "install-cccc-3333", changed: false }, { now: day("2026-03-03") });
    const first = await installsRoute.GET(req(`${INSTALLS}?limit=2`, { cookie: owner }));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const body = await first.json();
    expect(body.total).toBe(3);
    expect(body.versions).toEqual([
      { version: "0.10.0", installs: 1, changed: 0 },
      { version: "0.2.0", installs: 2, changed: 1 },
    ]);
    expect(body.days).toEqual([
      { day: "2026-03-03", first: 1, last: 2 },
      { day: "2026-03-02", first: 1, last: 1 },
      { day: "2026-03-01", first: 1, last: 0 },
    ]);
    expect(body.items).toEqual([
      { install: "install-cccc-3333", version: "0.10.0", changed: false, firstAsked: day("2026-03-03"), lastAsked: day("2026-03-03") },
      { install: "install-aaaa-1111", version: "0.2.0", changed: true, firstAsked: day("2026-03-01"), lastAsked: day("2026-03-03") },
    ]);
    expect(body.next).toBe(`${day("2026-03-03")}.install-aaaa-1111`);
    const second = await (await installsRoute.GET(req(`${INSTALLS}?limit=2&before=${encodeURIComponent(body.next)}`, { cookie: owner }))).json();
    expect(second.items.map((r: { install: string }) => r.install)).toEqual(["install-bbbb-2222"]);
    expect(second.next).toBeNull();
    for (const bad of ["?limit=0", "?limit=501", "?limit=x", "?before=nope", "?before=1.<x>"]) expect((await installsRoute.GET(req(`${INSTALLS}${bad}`, { cookie: owner }))).status, bad).toBe(400);
  });

  it("the installs: a token needs site:read; anyone else is refused", async () => {
    expect((await installsRoute.GET(req(INSTALLS, { token: make(["site:read"]) }))).status).toBe(200);
    const lacks = await installsRoute.GET(req(INSTALLS, { token: make(["runs:read"]) }));
    expect(lacks.status).toBe(403);
    expect(await lacks.json()).toMatchObject({ code: "scope", scope: "site:read" });
    expect((await installsRoute.GET(req(INSTALLS))).status).toBe(403);
    expect((await installsRoute.GET(req(INSTALLS, { cookie: account }))).status).toBe(403);
    expect(audits("apps.installs")).toHaveLength(1);
  });

  it("the update settings: read with site:read, changed with site:write, each change in the admin log", async () => {
    expect(await (await settingsRoute.GET(req(SETTINGS, { cookie: owner }))).json()).toEqual({ tell: true, share: 100 });
    const write = make(["site:write"]);
    const read = make(["site:read"]);
    expect((await settingsRoute.GET(req(SETTINGS, { token: read }))).status).toBe(200);
    expect((await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", token: read, body: { share: 10 } }))).status).toBe(403);
    const changed = await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", token: write, body: { share: 10 } }));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ tell: true, share: 10 });
    expect(getSetting("updatesShare")).toBe("10");
    expect(await (await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", cookie: owner, body: { tell: false, share: 100 } }))).json()).toEqual({ tell: false, share: 100 });
    const log = audits("site.updates").filter((a) => a.status === 200).map((a) => JSON.parse(a.detail_json!));
    expect(log).toEqual([
      { before: { tell: true, share: 100 }, after: { tell: true, share: 10 } },
      { before: { tell: true, share: 10 }, after: { tell: false, share: 100 } },
    ]);
    for (const bad of [{}, { share: 101 }, { share: -1 }, { share: 1.5 }, { share: "10" }, { tell: "off" }, { share: 10, more: 1 }, [], null]) {
      expect((await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", cookie: owner, body: bad }))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(offers.updateSettings()).toEqual({ tell: false, share: 100 });
    expect((await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", body: { share: 10 } }))).status).toBe(403);
    expect((await settingsRoute.PATCH(req(SETTINGS, { method: "PATCH", cookie: account, body: { share: 10 } }))).status).toBe(403);
  });
});

describe("what the owner reads of updates", () => {
  it("only the install's owner: an account, a guest, an admin token and a linked app's token get 403", async () => {
    await ask();
    const ok = await updateRoute.GET(req("/api/update", { cookie: owner }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toMatchObject({ version: OWN, asks: true, newest: { version: NEWER } });
    for (const o of [{}, { cookie: account }, { token: make(["site:read", "site:write"]) }, { token: "fuobe_app_notatoken" }]) {
      const r = await updateRoute.GET(req("/api/update", o));
      expect(r.status, JSON.stringify(Object.keys(o))).toBe(403);
      expect(JSON.stringify(await r.json())).not.toContain(NEWER);
    }
  });

  it("it is rate limited", async () => {
    let last = 200;
    let count = 0;
    while (last === 200 && count < 300) {
      last = (await updateRoute.GET(req("/api/update", { cookie: owner }))).status;
      count++;
    }
    expect(last).toBe(429);
    expect(count).toBe(121);
  });
});

describe("whether an app used a Fuobe, read from its data folder (the old-apps check)", () => {
  it("is no until a linked app is there, or an app of that version asked it for the newest version", async () => {
    const { hostUsed } = await import("../scripts/old-apps.mjs");
    const apps = await import("@/server/account-apps");
    apps.revokeAllGrants();
    // Nothing of either kind: a Fuobe nobody reached. A folder with no database at all says the same.
    expect(await hostUsed(dir, OLDER)).toBe(false);
    expect(await hostUsed(tempDir("fuobe-updates-empty-"), OLDER)).toBe(false);

    // An app asked for the newest version, as every Fuobe does of the one it is linked to.
    expect((await site.GET(req(`/api/v1/site?v=${OLDER}&install=${"a1".repeat(16)}&changed=0`))).status).toBe(200);
    expect(await hostUsed(dir, OLDER)).toBe(true);
    // Another release's app didn't.
    expect(await hostUsed(dir, NEWER)).toBe(false);
    db().prepare("DELETE FROM app_installs").run();
    expect(await hostUsed(dir, OLDER)).toBe(false);

    // An app was linked (the typed-code way), whatever its version says.
    const who = auth.createAccount("old-apps@example.com", "long enough").id;
    const start = apps.startDevice({ appName: "An older Fuobe", appVersion: null, installId: null });
    const device = apps.deviceForUserCode(start!.userCode);
    expect(apps.decideDevice(device!.id, who, true)).toBe(true);
    expect(apps.pollDevice(start!.deviceCode, () => true)).toMatchObject({ state: "tokens" });
    expect(await hostUsed(dir, NEWER)).toBe(true);
    apps.revokeAllGrants();
    expect(await hostUsed(dir, NEWER)).toBe(false);
  });
});
