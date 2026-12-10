import crypto from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers/temp-dir";

/**
 * A data folder whose linked apps' tables were made before an app's key and a pair's refresh token were kept: opening
 * it adds them, and fills them in for the links and runs it already has, so an app that signs in again after the
 * update still meets its own request ids.
 */

const dir = tempDir("fuobe-apps-upgrade-");
process.env.FUOBE_DATA_DIR = dir;
delete process.env.FUOBE_PASSWORD;

const ACCOUNT = "acct-1";
const ADDRESS = "http://localhost:3412";

// The tables as they were, with links and runs in them.
{
  const old = new Database(path.join(dir, "fuobe.db"));
  old.exec(`CREATE TABLE account_app_grants (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, app_name TEXT NOT NULL, app_address TEXT, app_version TEXT, install_id TEXT, scopes_json TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
    CREATE TABLE account_app_tokens (hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
    CREATE TABLE linked_runs (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, grant_id TEXT NOT NULL, request_id TEXT NOT NULL, generation_ids TEXT, created_at INTEGER NOT NULL, UNIQUE (grant_id, request_id));
    CREATE INDEX linked_runs_list ON linked_runs(grant_id, created_at, id);`);
  const grant = old.prepare("INSERT INTO account_app_grants (id, account_id, app_name, app_address, app_version, install_id, scopes_json, created_at) VALUES (?, ?, 'Fuobe', ?, '0.1.0', ?, '[]', 1)");
  grant.run("g-install", ACCOUNT, ADDRESS, "install-a");
  grant.run("g-bare", ACCOUNT, ADDRESS, null);
  grant.run("g-typed", ACCOUNT, null, "box-1");
  // A second link that came to name the same install later: both used one request id before keys were kept.
  grant.run("g-twin", ACCOUNT, ADDRESS, "install-a");
  const run = old.prepare("INSERT INTO linked_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, '[]', ?)");
  run.run("run-1", ACCOUNT, "g-install", "req-1", 1);
  run.run("run-bare", ACCOUNT, "g-bare", "req-1", 2);
  run.run("run-gone", ACCOUNT, "g-gone", "req-1", 3);
  run.run("run-dup-a", ACCOUNT, "g-install", "dup", 4);
  run.run("run-dup-b", ACCOUNT, "g-twin", "dup", 5);
  old.close();
}

const { db } = await import("@/server/db");
const apps = await import("@/server/account-apps");
const links = await import("@/server/link-runs");

describe("linked apps' tables made before", () => {
  it("get an app's key for each link and each run, and a pair's refresh token, once", () => {
    const columns = (table: string) => (db().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    expect(columns("account_app_grants")).toContain("app_key");
    expect(columns("linked_runs")).toContain("app_key");
    expect(columns("account_app_tokens")).toContain("from_hash");
    const keyOf = (id: string) => db().prepare("SELECT app_key FROM account_app_grants WHERE id = ?").pluck().get(id);
    // The key a link of the same install gets now: the same one.
    const install = apps.appKeyOf("any-new-id", ACCOUNT, ADDRESS, "install-a");
    expect(keyOf("g-install")).toBe(install);
    expect(keyOf("g-twin")).toBe(install);
    expect(keyOf("g-typed")).toBe(apps.appKeyOf("other", ACCOUNT, null, "box-1"));
    expect(keyOf("g-bare")).toBe("g-bare");
    const runKey = (id: string) => db().prepare("SELECT app_key FROM linked_runs WHERE id = ?").pluck().get(id);
    expect(runKey("run-1")).toBe(install);
    expect(runKey("run-bare")).toBe("g-bare");
    expect(runKey("run-gone")).toBe("g-gone");
    // One request id the twins both used: the first run keeps it under the key, the other stays its link's own.
    expect([runKey("run-dup-a"), runKey("run-dup-b")]).toEqual([install, "g-twin"]);
    // The old list's index is gone; the one by key is there.
    const indexes = db().prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'linked_runs'").pluck().all();
    expect(indexes).toEqual(expect.arrayContaining(["linked_runs_app_request", "linked_runs_app_list"]));
    expect(indexes).not.toContain("linked_runs_list");
  });

  it("a new link of the same install meets the runs its earlier link asked for", () => {
    const install = apps.appKeyOf("new-link", ACCOUNT, ADDRESS, "install-a");
    expect(links.linkRunByRequest({ accountId: ACCOUNT, appKey: install, requestId: "req-1" })?.id).toBe("run-1");
    expect(links.linkRunByRequest({ accountId: ACCOUNT, appKey: install, requestId: "dup" })?.id).toBe("run-dup-a");
    // Another account's same key and id: nothing.
    expect(links.linkRunByRequest({ accountId: "acct-2", appKey: install, requestId: "req-1" })).toBeNull();
  });
});

describe("a link written without a key while an older release still runs on the same data", () => {
  it("is served with the key the next start gives it, so its runs stay found", () => {
    const token = `fuobe_app_${crypto.randomBytes(32).toString("base64url")}`;
    db().prepare("INSERT INTO account_app_grants (id, account_id, app_name, app_address, install_id, scopes_json, created_at) VALUES ('g-older', ?, 'Fuobe', ?, 'install-z', '[]', 1)").run(ACCOUNT, ADDRESS);
    db()
      .prepare("INSERT INTO account_app_tokens (hash, grant_id, kind, created_at, expires_at) VALUES (?, 'g-older', 'access', ?, ?)")
      .run(crypto.createHash("sha256").update(token).digest("hex"), Date.now(), Date.now() + 3_600_000);
    const grant = apps.grantOfAccessToken(token);
    expect(grant?.appKey).toBe(apps.appKeyOf("g-older", ACCOUNT, ADDRESS, "install-z"));
    links.linkRunFor({ accountId: ACCOUNT, grantId: "g-older", appKey: grant!.appKey, requestId: "req-older" }, ["gen-1"]);
    // The next start fills in the key: the same one.
    globalThis.__fuobeDb!.close();
    globalThis.__fuobeDb = undefined;
    expect(db().prepare("SELECT app_key FROM account_app_grants WHERE id = 'g-older'").pluck().get()).toBe(grant!.appKey);
    expect(apps.grantOfAccessToken(token)?.appKey).toBe(grant!.appKey);
    expect(links.linkRunByRequest({ accountId: ACCOUNT, appKey: grant!.appKey, requestId: "req-older" })?.generationIds).toEqual(["gen-1"]);
  });
});
