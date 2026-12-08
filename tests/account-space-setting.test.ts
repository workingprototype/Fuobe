import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { tempDir } from "./helpers/temp-dir";

/**
 * The space every account may keep (settings.ts accountSpaceGb): 10 GB on a new install, changed in Settings → Accounts
 * or with GET and PATCH /api/admin/site/accounts, and read on every use, so the upload gate and its sentence follow a
 * change at once. And what all accounts together may keep when the files are in S3-compatible storage
 * (FUOBE_ACCOUNTS_SPACE_GB).
 */

const jar = { set: vi.fn(), delete: vi.fn(), get: vi.fn() };
vi.mock("next/headers", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/headers")>()), cookies: async () => jar }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const dir = tempDir("fuobe-space-setting-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:9";
process.env.FUOBE_PUBLIC_SIGNUP = "1";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_TRUST_PROXY;
delete process.env.FUOBE_ACCOUNTS_DISK_GB;
delete process.env.FUOBE_ACCOUNTS_SPACE_GB;
globalThis.__fuobeTestDiskFree = 1e13;

const auth = await import("@/server/auth");
const admin = await import("@/server/admin-tokens");
const { db } = await import("@/server/db");
const files = await import("@/server/account-files");
const { saveStorageState } = await import("@/server/file-store");
const { saveFile } = await import("@/server/storage");
const { resetRates } = await import("@/server/rate");
const { getSetting, publicSettings, setSetting } = await import("@/server/settings");
const { proxy } = await import("@/proxy");
const uploads = await import("@/app/api/uploads/route");
const settings = await import("@/app/api/settings/route");
const route = await import("@/app/api/admin/site/accounts/route");

const GB = 2 ** 30;
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100806000000", "hex"), Buffer.alloc(64)]);
const URL_ = "/api/admin/site/accounts";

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
const make = (scopes: (typeof admin.SCOPES)[number][]) => admin.createAdminToken({ name: `space ${++n}`, scopes, expiresInDays: null });
const audits = (action: string) => db().prepare("SELECT * FROM admin_audit WHERE action = ? ORDER BY id").all(action) as { actor: string; detail_json: string | null; status: number }[];

let owner = "";
let account = "";
let cookie = "";
beforeAll(() => {
  auth.setPassword("install password");
  owner = auth.createSession().value;
  account = auth.createAccount("space@example.com", "long enough").id;
  auth.setAccountGpu(account, { url: "https://gpu.example.com" });
  cookie = auth.createSession(account).value;
});
beforeEach(() => {
  resetRates();
  admin.revokeAllAdminTokens();
});
afterEach(() => {
  setSetting("accountSpaceGb", "", { audited: true });
  saveStorageState({ active: "disk", move: null });
  delete process.env.FUOBE_ACCOUNTS_DISK_GB;
  delete process.env.FUOBE_ACCOUNTS_SPACE_GB;
  db().prepare("DELETE FROM assets WHERE account_id IS NOT NULL").run();
});
afterAll(() => {
  globalThis.__fuobeTestDiskFree = undefined;
  delete process.env.FUOBE_PUBLIC_SIGNUP;
});

/** A result of the account that weighs `bytes` (only its row says so). */
function weigh(bytes: number) {
  const a = saveFile({ data: Buffer.from("x"), contentType: "image/png", source: "generation", accountId: account });
  db().prepare("UPDATE assets SET size = ? WHERE id = ?").run(bytes, a.id);
}

const upload = () =>
  uploads.POST(
    new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { cookie: `${auth.SESSION_COOKIE}=${cookie}`, "content-type": "image/png", "x-file-name": "a.png", "content-length": String(PNG.length) },
      body: PNG,
    }),
  );

describe("the space for each account: one number the owner sets", () => {
  it("is 10 GB on a new install, and the uploads part stays 1 GB", () => {
    expect(files.accountSpaceGb()).toBe(10);
    expect(files.ACCOUNT_LIMITS.totalBytes).toBe(10 * GB);
    expect(files.ACCOUNT_LIMITS.newAccountBytes).toBe(10 * GB);
    expect(files.accountTotalBytes(account)).toBe(10 * GB);
    expect(files.ACCOUNT_LIMITS.uploadsBytes).toBe(1 * GB);
    expect(files.ACCOUNT_MESSAGES.filesFull).toBe("Your files have reached 10 GB. Delete some runs to make room.");
  });

  it("a change applies at once: the gate and its sentence follow, with no restart", async () => {
    weigh(3 * GB);
    expect((await upload()).status).toBe(201);
    setSetting("accountSpaceGb", "2");
    expect(files.accountTotalBytes(account)).toBe(2 * GB);
    const full = await upload();
    expect(full.status).toBe(413);
    expect((await full.json()).error).toBe("Your files have reached 2 GB. Delete some runs to make room.");
    setSetting("accountSpaceGb", "25");
    expect(files.ACCOUNT_MESSAGES.filesFull).toMatch(/reached 25 GB/);
    expect((await upload()).status).toBe(201);
    // Left empty, it is the 10 GB a new install has.
    setSetting("accountSpaceGb", "");
    expect(files.accountSpaceGb()).toBe(10);
  });

  it("takes a whole number of GB from 1, and nothing else", () => {
    for (const bad of ["0", "1.5", "-3", "ten", "1e3", "1234567"]) expect(() => setSetting("accountSpaceGb", bad), bad).toThrow(/whole number of GB/);
    expect(files.accountSpaceGb()).toBe(10);
    setSetting("accountSpaceGb", "1");
    expect(files.accountSpaceGb()).toBe(1);
  });

  it("Settings saves it, and each change there is in the admin log with the value before and after", async () => {
    const saved = await settings.PUT(req("/api/settings", { method: "PUT", cookie: owner, body: { accountSpaceGb: " 40 " } }));
    expect(saved.status).toBe(200);
    expect(getSetting("accountSpaceGb")).toBe("40");
    expect(publicSettings().find((s) => s.name === "accountSpaceGb")).toMatchObject({ value: "40", secret: false });
    expect(JSON.parse(audits("settings.account_space").at(-1)!.detail_json!)).toEqual({ before: "10", after: "40" });
    const bad = await settings.PUT(req("/api/settings", { method: "PUT", cookie: owner, body: { accountSpaceGb: "lots" } }));
    expect(bad.status).toBe(400);
    expect(getSetting("accountSpaceGb")).toBe("40");
  });
});

describe("the space for each account: the admin API", () => {
  it("answers a guest 401 and an account 403 at the proxy, and lets the owner through", () => {
    for (const method of ["GET", "PATCH"]) {
      expect(proxy(req(URL_, { method })).status, method).toBe(401);
      expect(proxy(req(URL_, { method, cookie })).status, method).toBe(403);
      expect(passed(proxy(req(URL_, { method, cookie: owner }))), method).toBe(true);
    }
  });

  it("refuses anyone but the owner or a token with the scope", async () => {
    expect((await route.GET(req(URL_))).status).toBe(403);
    expect((await route.PATCH(req(URL_, { method: "PATCH", body: { spaceGb: 20 } }))).status).toBe(403);
    expect((await route.PATCH(req(URL_, { method: "PATCH", cookie, body: { spaceGb: 20 } }))).status).toBe(403);
    const other = make(admin.SCOPES.filter((s) => s !== "site:read" && s !== "site:write"));
    expect(await (await route.GET(req(URL_, { token: other.token }))).json()).toMatchObject({ code: "scope", scope: "site:read" });
    const reader = make(["site:read"]);
    expect(await (await route.GET(req(URL_, { token: reader.token }))).json()).toEqual({ spaceGb: 10 });
    const no = await route.PATCH(req(URL_, { token: reader.token, method: "PATCH", body: { spaceGb: 20 } }));
    expect(no.status).toBe(403);
    expect(await no.json()).toMatchObject({ code: "scope", scope: "site:write" });
    expect(files.accountSpaceGb()).toBe(10);
  });

  it("the owner and a site:write token change it, each change logged once with before and after; anything else is a 400", async () => {
    const more = await route.PATCH(req(URL_, { cookie: owner, method: "PATCH", body: { spaceGb: 20 } }));
    expect(more.status).toBe(200);
    expect(more.headers.get("cache-control")).toBe("no-store");
    expect(await more.json()).toEqual({ spaceGb: 20 });
    expect(files.accountTotalBytes(account)).toBe(20 * GB);
    expect(audits("site.accounts").at(-1)).toMatchObject({ actor: "owner", status: 200 });
    expect(JSON.parse(audits("site.accounts").at(-1)!.detail_json!)).toEqual({ before: 10, after: 20 });

    const writer = make(["site:write"]);
    const less = await route.PATCH(req(URL_, { token: writer.token, method: "PATCH", body: { spaceGb: 1 } }));
    expect(await less.json()).toEqual({ spaceGb: 1 });
    expect(audits("site.accounts").at(-1)).toMatchObject({ actor: "token", status: 200 });
    weigh(1 * GB);
    expect((await (await upload()).json()).error).toMatch(/reached 1 GB/);

    const logged = audits("settings.account_space").length;
    for (const body of [{ spaceGb: 0 }, { spaceGb: 2.5 }, { spaceGb: "20" }, { spaceGb: 1_000_000 }, {}, { spaceGb: 5, more: 1 }, null]) {
      const bad = await route.PATCH(req(URL_, { cookie: owner, method: "PATCH", body }));
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
    expect(audits("site.accounts").at(-1)).toMatchObject({ status: 400 });
    expect(files.accountSpaceGb()).toBe(1);
    // The admin API's change isn't logged twice.
    expect(audits("settings.account_space")).toHaveLength(logged);
  });
});

describe("what all accounts together may keep", () => {
  it("on the disk: a quarter of it, or FUOBE_ACCOUNTS_DISK_GB, as before", () => {
    expect(files.accountsMaxBytes(400 * GB)).toBe(100 * GB);
    process.env.FUOBE_ACCOUNTS_DISK_GB = "7";
    process.env.FUOBE_ACCOUNTS_SPACE_GB = "3";
    expect(files.accountsMaxBytes(400 * GB)).toBe(7 * GB);
  });

  it("in S3-compatible storage: no shared total, until FUOBE_ACCOUNTS_SPACE_GB sets one", async () => {
    saveStorageState({ active: "s3", move: null });
    process.env.FUOBE_ACCOUNTS_DISK_GB = "1";
    expect(files.accountsMaxBytes(400 * GB)).toBe(Infinity);
    saveStorageState({ active: "disk", move: null });
    weigh(900 * GB);
    saveStorageState({ active: "s3", move: null });
    expect(files.diskHasRoom()).toBe(true);
    process.env.FUOBE_ACCOUNTS_SPACE_GB = "500";
    expect(files.accountsMaxBytes(400 * GB)).toBe(500 * GB);
    expect(files.diskHasRoom()).toBe(false);
    process.env.FUOBE_ACCOUNTS_SPACE_GB = "2000";
    expect(files.diskHasRoom()).toBe(true);
    // Not a number: no shared total.
    process.env.FUOBE_ACCOUNTS_SPACE_GB = "plenty";
    expect(files.accountsMaxBytes()).toBe(Infinity);
  });
});
