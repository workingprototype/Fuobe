import crypto from "node:crypto";
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TINY_PNG } from "./helpers/fake-comfy-runner";
import { appRequest, linkApp, SITE, type AppCall } from "./helpers/link-v1";
import { tempDir } from "./helpers/temp-dir";

/**
 * The linked apps' API (/api/v1/) under many calls and on an account with many files: what one call costs, what calls
 * at the same moment share, and what is counted for an account whatever number of apps it linked.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 120_000 });

const dir = tempDir("fuobe-link-v1-load-");
process.env.FUOBE_DATA_DIR = dir;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
process.env.FUOBE_HOSTED_RUNS = "1";
process.env.FUOBE_HOSTED_FREE = "1";
process.env.COMFYUI_URL = "http://127.0.0.1:7";
for (const k of ["FUOBE_PASSWORD", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN", "FUOBE_MODERATION_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS"]) delete process.env[k];
globalThis.__fuobeTestDiskFree = 1e13;

const auth = await import("@/server/auth");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const fingerprints = await import("@/server/file-fingerprints");
const accountGpu = await import("@/server/account-gpu");
const { proxy } = await import("@/proxy");
const { NextRequest } = await import("next/server");
const sv1 = await import("@/server/link-v1");
const requests = await import("@/server/account-app-requests");
const routes = {
  account: await import("@/app/api/v1/account/route"),
  before: await import("@/app/api/v1/runs/check/route"),
  catalog: await import("@/app/api/v1/catalog/route"),
  check: await import("@/app/api/v1/uploads/check/route"),
  siteUploads: await import("@/app/api/uploads/route"),
};

type Tokens = Awaited<ReturnType<typeof linkApp>>;

let ann = { id: "", cookie: "" };
let annApp: Tokens;
let beaApp: Tokens;

beforeAll(async () => {
  auth.setPassword("install password");
  const a = auth.createAccount("ann@example.com", "long enough");
  const b = auth.createAccount("bea@example.com", "long enough");
  ann = { id: a.id, cookie: `${auth.SESSION_COOKIE}=${auth.createSession(a.id).value}` };
  annApp = await linkApp(a.id);
  beaApp = await linkApp(b.id);
});
afterAll(() => {
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "COMFYUI_URL"]) delete process.env[k];
});
beforeEach(() => {
  resetRates();
  process.env.FUOBE_ACCOUNT_APPS = "1";
});

const json = async <T,>(r: Response) => (await r.json()) as T;
const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");
const asAnn = (): AppCall => ({ bearer: annApp.accessToken });
const asBea = (): AppCall => ({ bearer: beaApp.accessToken });
const catalog = (o: AppCall = asAnn()) => routes.catalog.GET(appRequest("/api/v1/catalog", o));
const check = (files: unknown, o: AppCall = asAnn()) => routes.check.POST(appRequest("/api/v1/uploads/check", { ...o, body: { files } }));
const plan = (sql: string, ...args: unknown[]) => (db().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((r) => r.detail).join("\n");

/** A file sent from the account's own browser: stored with no fingerprint kept. `extra` sets its size. */
async function browserFile(extra: number): Promise<{ sha256: string; size: number }> {
  const bytes = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(extra)]));
  const r = await routes.siteUploads.POST(
    new Request(`${SITE}/api/uploads`, { method: "POST", headers: { host: "localhost:3000", cookie: ann.cookie, "content-type": "image/png", "content-length": String(bytes.byteLength), "x-file-name": "a.png" }, body: bytes as BodyInit }),
  );
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
  return { sha256: sha(bytes), size: bytes.byteLength };
}

/** Count the files opened to be read, and the most open at one moment, while `fn` runs. */
async function reading<T>(fn: () => Promise<T>): Promise<{ value: T; reads: number; most: number }> {
  const real = fs.createReadStream;
  let reads = 0;
  let open = 0;
  let most = 0;
  const spy = vi.spyOn(fs, "createReadStream").mockImplementation(((...args: Parameters<typeof real>) => {
    reads++;
    most = Math.max(most, ++open);
    return real(...args).once("close", () => open--);
  }) as typeof real);
  try {
    return { value: await fn(), reads, most };
  } finally {
    spy.mockRestore();
  }
}

describe("the check of files an account already has", () => {
  it("reads the account's files of one size from the index by size, then account, newest first", () => {
    const own = plan(fingerprints.knownFilesSql(), ann.id, 5, 20);
    expect(own).toMatch(/SEARCH a USING INDEX assets_size_account_at \(size=\? AND account_id=\?\)/);
    expect(own).not.toMatch(/TEMP B-TREE/);
    expect(own).not.toMatch(/SCAN/);
  });

  it("on an account with many files, the check reads the same way and finds a file by its size", async () => {
    const insert = db().prepare("INSERT INTO assets (id, kind, name, rel_path, content_type, size, source, generation_id, created_at, account_id, held) VALUES (?, 'image', NULL, ?, 'image/png', ?, 'upload', NULL, ?, ?, 0)");
    const N = 20_000;
    db().transaction(() => {
      for (let i = 0; i < N; i++) insert.run(`many${i}`, `uploads/many/${i}.png`, 1_000_000 + i, Date.now() - i, ann.id);
    })();
    try {
      // The same plan with the files there, also when the database is left to choose.
      for (const sql of [fingerprints.knownFilesSql(), fingerprints.knownFilesSql("")]) expect(plan(sql, ann.id, 5, 20)).toMatch(/SEARCH a USING INDEX assets_size_account_at \(size=\? AND account_id=\?\)/);
      const wanted = Array.from({ length: 100 }, (_, i) => ({ sha256: sha(Buffer.from(String(i))), size: 5_000_000 + i }));
      const r = await check(wanted);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ files: wanted });
      // One of the many is found by its size.
      expect((db().prepare(fingerprints.knownFilesSql()).all(ann.id, 1_000_007, 20) as { id: string }[]).map((x) => x.id)).toEqual(["many7"]);
    } finally {
      db().prepare("DELETE FROM assets WHERE id LIKE 'many%'").run();
    }
  });

  it("without the index the check still answers", async () => {
    const file = await browserFile(40);
    db().exec("DROP INDEX assets_size_account_at");
    try {
      const r = await check([file]);
      expect(r.status).toBe(200);
      expect((await json<{ files: { url?: string }[] }>(r)).files[0].url).toMatch(/^\/api\/v1\/files\//);
    } finally {
      db().exec("CREATE INDEX IF NOT EXISTS assets_size_account_at ON assets(size, account_id, created_at DESC)");
    }
  });

  it("checks at the same moment read each file once, not once for each check", async () => {
    const files: { sha256: string; size: number }[] = [];
    for (let i = 0; i < 5; i++) files.push(await browserFile(64));
    const N = 40;
    const { value, reads } = await reading(() => Promise.all(Array.from({ length: N }, (_, i) => check([files[i % 5]]))));
    expect(value.every((r) => r.status === 200)).toBe(true);
    for (const r of value) expect((await json<{ files: { url?: string }[] }>(r)).files[0].url).toMatch(/^\/api\/v1\/files\//);
    expect(reads).toBe(5);
    // Each is kept: the next check reads no file at all.
    const again = await reading(() => check(files));
    expect(again.reads).toBe(0);
    expect((await json<{ files: { url?: string }[] }>(again.value)).files.every((f) => f.url)).toBe(true);
  });

  it("one account's files are read one at a time, however many checks ask", async () => {
    const files: { sha256: string; size: number }[] = [];
    for (let i = 0; i < 6; i++) files.push(await browserFile(100 + i));
    const { value, reads, most } = await reading(() => Promise.all(files.map((f) => check([{ sha256: "f".repeat(64), size: f.size }]))));
    expect(value.every((r) => r.status === 200)).toBe(true);
    expect(reads).toBe(6);
    expect(most).toBe(1);
  });

  it("one check still reads only so many files, and an account with many reads waiting gets no more", async () => {
    const size = 300;
    const files: { sha256: string; size: number }[] = [];
    for (let i = 0; i < 20; i++) files.push(await browserFile(size - TINY_PNG.byteLength));
    expect(new Set(files.map((f) => f.size))).toEqual(new Set([size]));
    const one = await reading(() => check([{ sha256: "f".repeat(64), size }]));
    expect(one.reads).toBe(16);
    // Sixty sizes asked by sixty checks at once: the account's line of reads never grows past its cap.
    const sizes: number[] = [];
    for (let i = 0; i < 40; i++) sizes.push((await browserFile(400 + i)).size);
    const many = await reading(() => Promise.all(sizes.map((s) => check([{ sha256: "f".repeat(64), size: s }]))));
    expect(many.value.every((r) => r.status === 200)).toBe(true);
    expect(many.reads).toBe(32);
    expect(many.most).toBe(1);
    expect(globalThis.__fuobeFingerprintLines?.size ?? 0).toBe(0);
    expect(globalThis.__fuobeFingerprintReads?.size ?? 0).toBe(0);
  });
});

describe("the catalog read again and again", () => {
  it("an unchanged catalog answers its tag with neither the rules nor the catalog worked out again", async () => {
    globalThis.__fuobeLinkCatalogs?.clear();
    globalThis.__fuobeLinkCatalogRules?.clear();
    const rules = vi.spyOn(accountGpu, "poolRulesFor");
    try {
      const first = await catalog();
      expect(first.status).toBe(200);
      expect(rules).toHaveBeenCalledTimes(1);
      const etag = first.headers.get("etag")!;
      const made = [...globalThis.__fuobeLinkCatalogs!.values()][0].answer;
      for (let i = 0; i < 30; i++) expect((await catalog({ ...asAnn(), headers: { "if-none-match": etag } })).status).toBe(304);
      // Another account that reads the same catalog, with the same tag: nothing is worked out for it either.
      expect((await catalog({ ...asBea(), headers: { "if-none-match": etag } })).status).toBe(304);
      expect(rules).toHaveBeenCalledTimes(1);
      expect([...globalThis.__fuobeLinkCatalogs!.values()].map((k) => k.answer)).toEqual([made]);
      // After a few seconds both are worked out again, once.
      for (const kept of [globalThis.__fuobeLinkCatalogs!, globalThis.__fuobeLinkCatalogRules!]) for (const k of kept.values()) k.at -= 6000;
      for (let i = 0; i < 3; i++) expect((await catalog({ ...asAnn(), headers: { "if-none-match": etag } })).status).toBe(304);
      expect(rules).toHaveBeenCalledTimes(2);
    } finally {
      rules.mockRestore();
    }
  });
});

describe("what is counted for an account, whatever number of apps it linked", () => {
  const account = (o: AppCall) => routes.account.GET(appRequest("/api/v1/account", o));
  const before = (o: AppCall) => routes.before.POST(appRequest("/api/v1/runs/check", { ...o, body: { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" } }));
  /** The same check as the account's own browser sends it, at the proxy (where this Fuobe counts it). */
  const browserCheck = () => proxy(new NextRequest(`${SITE}/api/generations?preview=1`, { method: "POST", headers: { host: "localhost:3000", cookie: ann.cookie, origin: SITE } }));

  it("the ceiling on every call from one address sits above what each route lets one address call, all together", () => {
    const together = Object.values(sv1.V1_RATES).reduce((a, b) => a + b, 0) * sv1.V1_ADDRESS_TIMES;
    expect(requests.V1_CEILING.address).toBeGreaterThanOrEqual(together);
  });

  it("every route has an allowance for all of the account's apps together", async () => {
    const one = sv1.V1_RATES.account;
    const all = one * sv1.V1_ACCOUNT_TIMES;
    const apps = [annApp];
    for (let i = 0; i < 4; i++) apps.push(await linkApp(ann.id, { installId: `install-many-${i}` }));
    // Five apps, each well inside its own allowance.
    let ok = 0;
    for (let i = 0; i < all; i++) {
      const r = await account({ bearer: apps[i % apps.length].accessToken });
      if (r.status === 200) ok++;
    }
    expect(ok).toBe(all);
    expect(all / apps.length).toBeLessThan(one);
    const over = await account({ bearer: apps[0].accessToken });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ code: "too-many" });
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another account's app isn't slowed by it.
    expect((await account(asBea())).status).toBe(200);
  });

  it("the check before a run shares one allowance with the account's own browser", async () => {
    const most = sv1.V1_RATES.before;
    // Half from the browser, half from an app: together they use the allowance up.
    for (let i = 0; i < most / 2; i++) expect(browserCheck().status).toBe(200);
    for (let i = 0; i < most / 2; i++) expect((await before(asAnn())).status).not.toBe(429);
    const over = await before(asAnn());
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ code: "too-many" });
    expect(browserCheck().status).toBe(429);
    // A second app of the account has none left either; another account has all of its own.
    const second = await linkApp(ann.id, { installId: "install-second" });
    expect((await before({ bearer: second.accessToken })).status).toBe(429);
    expect((await before(asBea())).status).not.toBe(429);
  });
});
