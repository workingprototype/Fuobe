import crypto from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listenOnFreePort } from "./helpers/fake-billing";
import { startFakeComfy, TINY_PNG, type FakeComfy } from "./helpers/fake-comfy-runner";
import { appRequest, linkApp, params, readEvents, SITE, until, type AppCall } from "./helpers/link-v1";
import { tempDir } from "./helpers/temp-dir";

/**
 * The linked apps' API (/api/v1/): each route takes an app's access token and acts as the account that linked the app,
 * on that account's own runs and files only. Every refusal is `{ error, code }`. Runs here go to this install's own
 * ComfyUI (a stand-in), with hosted runs on and free.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 60_000 });

const dir = tempDir("fuobe-link-v1-");
process.env.FUOBE_DATA_DIR = dir;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
process.env.FUOBE_HOSTED_RUNS = "1";
process.env.FUOBE_HOSTED_FREE = "1";
for (const k of ["FUOBE_PASSWORD", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN", "FUOBE_MODERATION_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS"]) delete process.env[k];
globalThis.__fuobeTestDiskFree = 1e13;

const probe = http.createServer();
const comfyPort = await listenOnFreePort(probe);
await new Promise<void>((r) => probe.close(() => r()));
const comfy: FakeComfy = await startFakeComfy({ output: "image", delayMs: 0 }, comfyPort);
process.env.COMFYUI_URL = comfy.url;

const auth = await import("@/server/auth");
const apps = await import("@/server/account-apps");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const { proxy, config } = await import("@/proxy");
const { NextRequest } = await import("next/server");
const { purgeAccount } = await import("@/server/account-sweep");
const v1 = await import("@/lib/link-v1");
const v1Server = await import("@/server/link-v1");
const routes = {
  site: await import("@/app/api/v1/site/route"),
  account: await import("@/app/api/v1/account/route"),
  catalog: await import("@/app/api/v1/catalog/route"),
  uploads: await import("@/app/api/v1/uploads/route"),
  check: await import("@/app/api/v1/uploads/check/route"),
  runs: await import("@/app/api/v1/runs/route"),
  before: await import("@/app/api/v1/runs/check/route"),
  balance: await import("@/app/api/v1/balance/route"),
  button: await import("@/app/api/v1/button/route"),
  run: await import("@/app/api/v1/runs/[id]/route"),
  cancel: await import("@/app/api/v1/runs/[id]/cancel/route"),
  events: await import("@/app/api/v1/runs/[id]/events/route"),
  preview: await import("@/app/api/v1/runs/[id]/preview/route"),
  files: await import("@/app/api/v1/files/[...ref]/route"),
  generations: await import("@/app/api/generations/route"),
  siteFiles: await import("@/app/api/files/[...path]/route"),
};

type Run = import("@/lib/link-v1").V1Run;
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
afterAll(async () => {
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE"]) delete process.env[k];
  await comfy.close();
});
beforeEach(() => {
  resetRates();
  comfy.opts.delayMs = 0;
  process.env.FUOBE_ACCOUNT_APPS = "1";
});

const IMAGE = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" };
const rid = () => `r-${crypto.randomUUID()}`;
const json = async <T,>(r: Response) => (await r.json()) as T;
type Refusal = { error: string; code: string; label?: string; needs?: unknown; card?: unknown; accountUrl?: string };

const call = {
  site: (o: AppCall = {}) => routes.site.GET(appRequest("/api/v1/site", o)),
  account: (o: AppCall = {}) => routes.account.GET(appRequest("/api/v1/account", o)),
  catalog: (o: AppCall = {}) => routes.catalog.GET(appRequest("/api/v1/catalog", o)),
  upload: (bytes: Uint8Array, type: string, o: AppCall = {}) => routes.uploads.POST(appRequest("/api/v1/uploads", { ...o, bytes, headers: { "content-type": type, "x-file-name": "picture.png", ...o.headers } })),
  check: (files: unknown, o: AppCall = {}) => routes.check.POST(appRequest("/api/v1/uploads/check", { ...o, body: { files } })),
  start: (body: unknown, o: AppCall = {}) => routes.runs.POST(appRequest("/api/v1/runs", { ...o, body })),
  before: (body: unknown, o: AppCall = {}) => routes.before.POST(appRequest("/api/v1/runs/check", { ...o, body })),
  balance: (o: AppCall = {}) => routes.balance.GET(appRequest("/api/v1/balance", o)),
  button: (key: unknown, o: AppCall = {}) => routes.button.POST(appRequest("/api/v1/button", { ...o, body: { key } })),
  list: (query: string, o: AppCall = {}) => routes.runs.GET(appRequest(`/api/v1/runs${query}`, o)),
  run: (id: string, o: AppCall = {}) => routes.run.GET(appRequest(`/api/v1/runs/${id}`, o), params({ id })),
  cancel: (id: string, o: AppCall = {}) => routes.cancel.POST(appRequest(`/api/v1/runs/${id}/cancel`, { method: "POST", ...o }), params({ id })),
  events: (id: string, o: AppCall = {}) => routes.events.GET(appRequest(`/api/v1/runs/${id}/events`, o), params({ id })),
  preview: (id: string, o: AppCall = {}) => routes.preview.GET(appRequest(`/api/v1/runs/${id}/preview?n=0`, o), params({ id })),
  file: (url: string, o: AppCall = {}) => routes.files.GET(appRequest(url, o), params({ ref: url.slice(v1.V1_FILES.length).split("/") })),
};

const asAnn = (): AppCall => ({ bearer: annApp.accessToken });
const asBea = (): AppCall => ({ bearer: beaApp.accessToken });

/** Start a run as Ann's app and answer with it. */
async function started(body: Record<string, unknown> = {}, o: AppCall = asAnn()): Promise<Run> {
  const r = await call.start({ ...IMAGE, requestId: rid(), ...body }, o);
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
  return (await json<{ run: Run }>(r)).run;
}
const read = async (id: string, o: AppCall = asAnn()) => (await json<{ run: Run }>(await call.run(id, o))).run;
const done = (id: string, o: AppCall = asAnn()) => until(async () => (v1.finalState((await read(id, o)).state) ? read(id, o) : null));
const rowsOf = (accountId: string) => (db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(accountId) as { n: number }).n;

/** Every route but the one that takes no token, each as an app calls it (`id`: a run of Ann's, `file`: a file of hers). */
const withToken = (id: string, file: string): Record<string, (o: AppCall) => Promise<Response>> => ({
  "GET /api/v1/account": (o) => call.account(o),
  "GET /api/v1/catalog": (o) => call.catalog(o),
  "POST /api/v1/uploads": (o) => call.upload(new Uint8Array(TINY_PNG), "image/png", o),
  "POST /api/v1/uploads/check": (o) => call.check([{ sha256: "a".repeat(64), size: 10 }], o),
  "POST /api/v1/runs": (o) => call.start({ ...IMAGE, requestId: rid() }, o),
  "POST /api/v1/runs/check": (o) => call.before({ ...IMAGE }, o),
  "GET /api/v1/balance": (o) => call.balance(o),
  "GET /api/v1/runs": (o) => call.list("", o),
  "GET /api/v1/runs/<id>": (o) => call.run(id, o),
  "POST /api/v1/runs/<id>/cancel": (o) => call.cancel(id, o),
  "GET /api/v1/runs/<id>/events": (o) => call.events(id, o),
  "GET /api/v1/files/<ref>": (o) => call.file(file, o),
});

describe("who may call", () => {
  let id = "";
  let file = "";
  beforeAll(async () => {
    const run = await started();
    id = run.id;
    file = (await done(id))!.outputs[0].url;
  });

  it("an app's token works on every route", async () => {
    for (const [name, go] of Object.entries(withToken(id, file))) {
      const r = await go(asAnn());
      expect([200, 201], name).toContain(r.status);
      await r.body?.cancel();
    }
    // A run that has ended has no preview picture: the route still answers the app, in the one shape.
    const preview = await call.preview(id, asAnn());
    expect(preview.status).toBe(404);
    expect((await json<Refusal>(preview)).code).toBe("not-found");
    // A button nobody gave: the route answers the app the same way.
    const press = await call.button("no-such-button", asAnn());
    expect(press.status).toBe(404);
    expect((await json<Refusal>(press)).code).toBe("not-found");
  });

  it("no token, a token that isn't one, and a session cookie: sign in again", async () => {
    for (const [name, go] of Object.entries({ ...withToken(id, file), "GET /api/v1/runs/<id>/preview": (o: AppCall) => call.preview(id, o), "POST /api/v1/button": (o: AppCall) => call.button("a-button", o) })) {
      for (const who of [{}, { bearer: "fuobe_app_not-a-real-token" }, { cookie: ann.cookie }, { bearer: annApp.refreshToken }] as AppCall[]) {
        const r = await go(who);
        expect(r.status, `${name} ${JSON.stringify(Object.keys(who))}`).toBe(401);
        const body = await json<Refusal>(r);
        expect(body.code, name).toBe("sign-in-again");
        expect(Object.keys(body).sort(), name).toEqual(["code", "error"]);
        expect(r.headers.get("www-authenticate"), name).toMatch(/^Bearer/);
      }
    }
  });

  it("an app that was removed, and an account that was switched off: sign in again", async () => {
    const cay = auth.createAccount("cay@example.com", "long enough");
    const one = await linkApp(cay.id);
    expect((await call.account({ bearer: one.accessToken })).status).toBe(200);
    apps.revokeGrant(cay.id, one.grant.id);
    for (const [name, go] of Object.entries(withToken(id, file))) {
      const r = await go({ bearer: one.accessToken });
      expect(r.status, name).toBe(401);
      expect((await json<Refusal>(r)).code, name).toBe("sign-in-again");
    }
    const two = await linkApp(cay.id);
    expect((await call.account({ bearer: two.accessToken })).status).toBe(200);
    auth.setAccountDisabled(cay.id, true);
    expect((await call.account({ bearer: two.accessToken })).status).toBe(401);
    expect((await call.start({ ...IMAGE, requestId: rid() }, { bearer: two.accessToken })).status).toBe(401);
  });

  it("with linked apps off, every route answers 404 not-here, as if it weren't there", async () => {
    delete process.env.FUOBE_ACCOUNT_APPS;
    for (const [name, go] of Object.entries({ ...withToken(id, file), "GET /api/v1/runs/<id>/preview": (o: AppCall) => call.preview(id, o), "POST /api/v1/button": (o: AppCall) => call.button("a-button", o), "GET /api/v1/site": (o: AppCall) => call.site(o) })) {
      for (const who of [asAnn(), {}]) {
        const r = await go(who);
        expect(r.status, name).toBe(404);
        expect((await json<Refusal>(r)).code, name).toBe("not-here");
      }
    }
    // Before any other check: a file sent from another site's page is told the same.
    const elsewhere = await call.upload(new Uint8Array(TINY_PNG), "image/png", { ...asAnn(), headers: { origin: "http://evil.example" } });
    expect(elsewhere.status).toBe(404);
    expect(await elsewhere.json()).toEqual({ error: expect.any(String), code: "not-here" });
  });

  it("another account's token reads none of this account's runs or files", async () => {
    for (const go of [call.run, call.cancel, call.events, call.preview]) {
      const r = await go(id, asBea());
      expect(r.status).toBe(404);
      expect((await json<Refusal>(r)).code).toBe("not-found");
    }
    const r = await call.file(file, asBea());
    expect(r.status).toBe(404);
    expect((await json<Refusal>(r)).code).toBe("not-found");
    expect((await json<{ runs: Run[] }>(await call.list("", asBea()))).runs.map((x) => x.id)).not.toContain(id);
    // Nor does it run with this account's file as its input.
    const borrowed = await call.start({ ...IMAGE, requestId: rid(), inputs: { images: [file] } }, asBea());
    expect(borrowed.status).toBe(409);
    expect((await json<Refusal>(borrowed)).code).toBe("upload-again");
    // The run still goes on untouched.
    expect((await read(id)).state).toBe("done");
  });

  it("the proxy lets the API answer for itself, and keeps an app's token off every other route", async () => {
    const via = (path: string, o: AppCall = {}) => proxy(new NextRequest(`${SITE}${path}`, { method: o.method ?? "GET", headers: { host: "localhost:3000", ...(o.bearer && { authorization: `Bearer ${o.bearer}` }), ...(o.cookie && { cookie: o.cookie }) } }));
    const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";
    for (const path of ["/api/v1/site", "/api/v1/account", "/api/v1/balance", "/api/v1/button", "/api/v1/runs", "/api/v1/runs/check", `/api/v1/runs/${id}`, `/api/v1/runs/${id}/events`, file]) {
      expect(passed(via(path)), path).toBe(true);
      expect(passed(via(path, asAnn())), path).toBe(true);
      expect(passed(via(path, { cookie: ann.cookie })), path).toBe(true);
    }
    // A token that isn't live stops at the proxy with the same answer the route gives.
    expect(via("/api/v1/account", { bearer: "fuobe_app_nope" }).status).toBe(401);
    for (const path of ["/api/generations", "/api/generations?preview=1", "/api/billing/interest", "/api/uploads", "/api/status", "/api/account/apps", file.replace("/api/v1/files/", "/api/files/")]) {
      const r = via(path, asAnn());
      expect(r.status, path).toBe(403);
      expect((await json<Refusal>(r)).code, path).toBe("app-token");
    }
    // A file streams straight to its route (the proxy doesn't hold it), which checks where it comes from itself.
    expect(new RegExp(`^${config.matcher[0]}$`).test("/api/v1/uploads")).toBe(false);
    expect(new RegExp(`^${config.matcher[0]}$`).test("/api/v1/uploads/check")).toBe(true);
    const elsewhere = await call.upload(new Uint8Array(TINY_PNG), "image/png", { ...asAnn(), headers: { origin: "http://evil.example" } });
    expect(elsewhere.status).toBe(403);
    expect((await json<Refusal>(elsewhere)).code).toBe("declined");
    // A request from another site's page is stopped at the proxy: under the API, in the API's one shape.
    const from = (path: string) => proxy(new NextRequest(`${SITE}${path}`, { method: "POST", headers: { host: "localhost:3000", authorization: `Bearer ${annApp.accessToken}`, origin: "http://evil.example" } }));
    for (const path of ["/api/v1/runs", "/api/v1/runs/check", "/api/v1/uploads/check", "/api/v1/button"]) {
      const r = from(path);
      expect(r.status, path).toBe(v1.V1_STATUS.declined);
      expect(await r.json(), path).toEqual({ error: expect.any(String), code: "declined" });
    }
    expect(Object.keys(await json<Record<string, unknown>>(from("/api/generations")))).toEqual(["error"]);
  });

  it("the app's version and install id are kept on its grant", async () => {
    const r = await call.account({ ...asAnn(), headers: { "x-fuobe-app-version": "0.9.1", "x-fuobe-install": "install-z" } });
    expect(r.status).toBe(200);
    const grant = apps.listGrants(ann.id).find((g) => g.id === annApp.grant.id)!;
    expect(grant.appVersion).toBe("0.9.1");
    expect(grant.installId).toBe("install-z");
  });

  it("a request that is told to come back changes nothing on the grant, and writes nothing", async () => {
    const said = (i: number) => ({ ...asAnn(), headers: { "x-fuobe-app-version": `2.0.${i}`, "x-fuobe-install": `install-over-${i}` } });
    for (let i = 0; i < v1Server.V1_RATES.account; i++) expect((await call.account(asAnn())).status).toBe(200);
    const grantNow = () => apps.listGrants(ann.id).find((g) => g.id === annApp.grant.id)!;
    const was = grantNow();
    const writes = () => (db().prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const before = writes();
    for (let i = 0; i < 50; i++) expect((await call.account(said(i))).status).toBe(429);
    expect(writes()).toBe(before);
    expect(grantNow()).toEqual(was);
    // Within its rate again, what it says is kept.
    resetRates();
    expect((await call.account(said(7))).status).toBe(200);
    expect(grantNow()).toMatchObject({ appVersion: "2.0.7", installId: "install-over-7" });
  });

  it("an app that calls too often is told when to come back, and another app isn't slowed by it", async () => {
    let last: Response | undefined;
    for (let i = 0; i < 61; i++) last = await call.account(asAnn());
    expect(last!.status).toBe(429);
    expect((await json<Refusal>(last!)).code).toBe("too-many");
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call.account(asBea())).status).toBe(200);
  });
});

describe("site and account", () => {
  it("the site says what it speaks, with no token", async () => {
    const r = await call.site();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=60");
    // (The newest app version is left out while this Fuobe knows none.)
    expect(await r.json()).toEqual({ api: ["v1"], linking: true, signIn: ["email"], placeName: "Our GPUs" });
  });

  it("with sign-up closed, the site says linking is off", async () => {
    globalThis.__fuobeLinkSite?.clear();
    process.env.FUOBE_PUBLIC_SIGNUP = "0";
    try {
      const r = await call.site();
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ linking: false, signIn: [] });
    } finally {
      process.env.FUOBE_PUBLIC_SIGNUP = "1";
      globalThis.__fuobeLinkSite?.clear();
    }
  });

  it("the account is named by its email, most of it left out, with the address of its page", async () => {
    const r = await call.account(asAnn());
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ name: "an••••@example.com", accountUrl: `${SITE}/settings#account` });
    expect(v1.maskedEmail("x@example.com")).toBe("x••••@example.com");
  });
});

describe("the catalog", () => {
  it("says what the GPUs here take, and what runs elsewhere with its label and needs", async () => {
    const r = await call.catalog(asAnn());
    expect(r.status).toBe(200);
    const c = await json<import("@/lib/link-v1").V1Catalog>(r);
    expect(c.placeName).toBe("Our GPUs");
    const turbo = c.models.find((m) => m.id === "oss-z-image-turbo")!;
    expect(turbo).toMatchObject({ here: true, kind: "image" });
    expect(turbo.ops).toContain("t2i");
    expect(turbo.label).toBeUndefined();
    const regen = c.models.find((m) => m.id === "oss-h3-regenerate");
    if (regen) expect(regen).toMatchObject({ here: false, label: "Self-hosted", needs: { kind: "gpu", memoryGb: 48 } });
    const paid = c.models.find((m) => !m.here && (m.needs as { kind?: string } | undefined)?.kind === "key");
    expect(paid?.label).toMatch(/^Self-hosted · your .+ key$/);
    expect(c.apps.length).toBeGreaterThan(0);
    expect(c.options.every((o) => o.id.includes(":"))).toBe(true);
    expect(c.uploads).toEqual({ image: true, video: expect.any(Boolean), audio: expect.any(Boolean) });
    // Nothing about what a run costs or how many an account may make.
    expect(JSON.stringify(c)).not.toMatch(/price|credit|usage|limit|plan\b/i);
  });

  it("an unchanged catalog answers 304 to its tag", async () => {
    const first = await call.catalog(asAnn());
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[\w-]+"$/);
    const again = await call.catalog({ ...asAnn(), headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    expect((await call.catalog({ ...asAnn(), headers: { "if-none-match": '"other"' } })).status).toBe(200);
  });

  it("accounts that read the same catalog share one, and the tag answers without working it out again", async () => {
    const kept = () => globalThis.__fuobeLinkCatalogs!;
    kept().clear();
    const first = await call.catalog(asAnn());
    expect(kept().size).toBe(1);
    const [made] = [...kept().values()];
    const other = await call.catalog(asBea());
    expect(kept().size).toBe(1);
    expect([...kept().values()][0].answer).toBe(made.answer);
    expect(other.headers.get("etag")).toBe(first.headers.get("etag"));
    expect(await other.text()).toBe(await first.text());
    // Bea's app, with the tag Ann's answer had: nothing is sent, and nothing is made.
    const again = await call.catalog({ ...asBea(), headers: { "if-none-match": first.headers.get("etag")! } });
    expect(again.status).toBe(304);
    expect([...kept().values()][0].answer).toBe(made.answer);
    // An account that may send other kinds of file reads its own catalog.
    const cay = auth.createAccount("catalog-own@example.com", "long enough");
    auth.setAccountGpu(cay.id, { url: comfy.url });
    const own = await linkApp(cay.id);
    const mine = await json<import("@/lib/link-v1").V1Catalog>(await call.catalog({ bearer: own.accessToken }));
    expect(mine.uploads).toEqual({ image: true, video: true, audio: true });
    expect(kept().size).toBeGreaterThanOrEqual(1);
  });

  it("with hosted runs off, everything runs on the person's own GPU or key", async () => {
    delete process.env.FUOBE_HOSTED_RUNS;
    globalThis.__fuobeLinkCatalogs?.clear();
    try {
      const c = await json<import("@/lib/link-v1").V1Catalog>(await call.catalog(asAnn()));
      expect("placeName" in c).toBe(false);
      expect(c.models.some((m) => m.here)).toBe(false);
      expect(c.models.find((m) => m.id === "oss-z-image-turbo")).toMatchObject({ here: false, label: "Self-hosted", needs: { kind: "gpu" } });
      expect(c.uploads).toEqual({ image: false, video: false, audio: false });
      // And a run says so, with nothing made: an account with no GPU or key of its own has nowhere to run it.
      const before = rowsOf(ann.id);
      const r = await call.start({ ...IMAGE, requestId: rid() }, asAnn());
      expect(r.status).toBe(409);
      expect((await json<Refusal>(r)).code).toBe("not-here");
      const sent = await call.upload(new Uint8Array(TINY_PNG), "image/png", asAnn());
      expect(sent.status).toBe(409);
      expect((await json<Refusal>(sent)).code).toBe("not-here");
      expect(rowsOf(ann.id)).toBe(before);
    } finally {
      process.env.FUOBE_HOSTED_RUNS = "1";
      globalThis.__fuobeLinkCatalogs?.clear();
    }
  });
});

describe("files an app sends", () => {
  const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");
  /** A PNG nobody has sent yet (its bytes differ after the picture's own). */
  const png = () => new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));

  it("a file is stored as the account's own, and read back with the token", async () => {
    const bytes = png();
    const r = await call.upload(bytes, "image/png", asAnn());
    expect(r.status).toBe(201);
    const { file } = await json<{ file: import("@/lib/link-v1").V1File }>(r);
    expect(file).toEqual({ url: expect.stringMatching(/^\/api\/v1\/files\/uploads\//), kind: "image", contentType: "image/png", size: bytes.byteLength });
    const back = await call.file(file.url, asAnn());
    expect(back.status).toBe(200);
    expect(Buffer.from(await back.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    const part = await call.file(file.url, { ...asAnn(), headers: { range: "bytes=1-3" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 1-3/${bytes.byteLength}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(Buffer.from(bytes.subarray(1, 4)))).toBe(true);
    // A range past the file's end: the one shape, with the file's size.
    const past = await call.file(file.url, { ...asAnn(), headers: { range: `bytes=${bytes.byteLength + 10}-` } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${bytes.byteLength}`);
    expect(past.headers.get("cache-control")).toBe("no-store");
    expect(await past.json()).toEqual({ error: v1.V1_ERRORS.invalid, code: "invalid" });
    // The account's own browser reads the same file at the site's own address.
    const rel = file.url.slice(v1.V1_FILES.length);
    const own = await routes.siteFiles.GET(new Request(`${SITE}/api/files/${rel}`), params({ path: rel.split("/") }));
    expect(Buffer.from(await own.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  });

  it("the route makes the checks the site's own upload makes", async () => {
    const page = await call.upload(new TextEncoder().encode("<html><script>1</script></html>"), "image/png", asAnn());
    expect(page.status).toBe(400);
    expect((await json<Refusal>(page)).code).toBe("invalid");
    const form = await call.upload(png(), "multipart/form-data; boundary=x", asAnn());
    expect((await json<Refusal>(form)).code).toBe("invalid");
    const noLength = await routes.uploads.POST(new Request(`${SITE}/api/v1/uploads`, { method: "POST", headers: { host: "localhost:3000", authorization: `Bearer ${annApp.accessToken}`, "content-type": "image/png" } }));
    expect((await json<Refusal>(noLength)).code).toBe("invalid");
    const huge = await call.upload(png(), "image/png", { ...asAnn(), headers: { "content-length": String(900 * 1024 * 1024) } });
    expect(huge.status).toBe(413);
    expect((await json<Refusal>(huge)).code).toBe("too-big");
  });

  it("a file cut short on the way is not kept as the file: the app sends it again", async () => {
    const bytes = png();
    const assets = () => (db().prepare("SELECT COUNT(*) AS n FROM assets WHERE account_id = ?").get(ann.id) as { n: number }).n;
    const before = assets();
    const send = (body: ReadableStream<Uint8Array>) =>
      routes.uploads.POST(
        new Request(`${SITE}/api/v1/uploads`, {
          method: "POST",
          headers: { host: "localhost:3000", authorization: `Bearer ${annApp.accessToken}`, "content-type": "image/png", "content-length": String(bytes.byteLength) },
          body,
          duplex: "half",
        } as RequestInit),
      );
    // The connection drops half-way.
    const dropped = await send(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.subarray(0, 20));
        },
        pull(c) {
          c.error(new Error("connection lost"));
        },
      }),
    );
    expect(dropped.status).toBeGreaterThanOrEqual(400);
    expect(Object.keys(await dropped.json()).sort()).toEqual(["code", "error"]);
    // It ends early, as if whole: fewer bytes than it said.
    const short = await send(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.subarray(0, bytes.byteLength - 4));
          c.close();
        },
      }),
    );
    expect(short.status, JSON.stringify(await short.clone().json())).toBe(409);
    expect(await short.json()).toEqual({ error: v1.V1_ERRORS["upload-again"], code: "upload-again" });
    expect(assets()).toBe(before);
    expect(await (await call.check([{ sha256: sha(bytes.subarray(0, bytes.byteLength - 4)), size: bytes.byteLength - 4 }], asAnn())).json()).toEqual({ files: [{ sha256: sha(bytes.subarray(0, bytes.byteLength - 4)), size: bytes.byteLength - 4 }] });
    // Sent again whole, it is kept.
    expect((await call.upload(bytes, "image/png", asAnn())).status).toBe(201);
    expect(assets()).toBe(before + 1);
  });

  it("a check says which files the account already has, and never names another account's", async () => {
    const bytes = png();
    const { file } = await json<{ file: { url: string } }>(await call.upload(bytes, "image/png", asAnn()));
    const other = png();
    const asked = [{ sha256: sha(bytes), size: bytes.byteLength }, { sha256: sha(other), size: other.byteLength }];
    const r = await call.check(asked, asAnn());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ files: [{ ...asked[0], url: file.url }, asked[1]] });
    expect(await (await call.check(asked, asBea())).json()).toEqual({ files: asked });
    // A run's result is known by its bytes too.
    const run = (await done((await started()).id))!;
    const out = Buffer.from(await (await call.file(run.outputs[0].url, asAnn())).arrayBuffer());
    const known = await json<{ files: { url?: string }[] }>(await call.check([{ sha256: sha(out), size: out.byteLength }], asAnn()));
    expect(known.files[0].url).toMatch(/^\/api\/v1\/files\//);
    for (const bad of [[], [{ sha256: "nope", size: 1 }], [{ sha256: sha(bytes), size: 0 }], "x", Array.from({ length: 101 }, () => asked[0])]) {
      const no = await call.check(bad, asAnn());
      expect(no.status).toBe(400);
      expect((await json<Refusal>(no)).code).toBe("invalid");
    }
  });

  it("a file that was deleted is gone for the app too, and a run that names it says to send it again", async () => {
    const bytes = png();
    const { file } = await json<{ file: { url: string } }>(await call.upload(bytes, "image/png", asAnn()));
    const { deleteAsset } = await import("@/server/storage");
    const rel = file.url.slice(v1.V1_FILES.length);
    const asset = db().prepare("SELECT id FROM assets WHERE rel_path IN (?, ?)").get(rel, rel.split("/").join("\\")) as { id: string };
    expect(db().prepare("SELECT 1 FROM file_fingerprints WHERE asset_id = ?").get(asset.id)).toBeTruthy();
    deleteAsset(asset.id);
    expect(db().prepare("SELECT 1 FROM file_fingerprints WHERE asset_id = ?").get(asset.id)).toBeUndefined();
    const gone = await call.file(file.url, asAnn());
    expect(gone.status).toBe(404);
    expect((await json<Refusal>(gone)).code).toBe("not-found");
    expect(await (await call.check([{ sha256: sha(bytes), size: bytes.byteLength }], asAnn())).json()).toEqual({ files: [{ sha256: sha(bytes), size: bytes.byteLength }] });
    const r = await call.start({ ...IMAGE, requestId: rid(), inputs: { images: [file.url] } }, asAnn());
    expect(r.status).toBe(409);
    expect((await json<Refusal>(r)).code).toBe("upload-again");
    for (const ref of ["/api/v1/files/../auth.json", "/api/v1/files/uploads/..%2f..%2fauth.json", "/api/v1/files/nothing/here.png"]) {
      expect((await call.file(ref, asAnn())).status, ref).toBe(404);
    }
  });
});

describe("runs", () => {
  it("a run is made, followed to its end, and its result fetched", async () => {
    const before = rowsOf(ann.id);
    const run = await started();
    expect(run).toMatchObject({ id: expect.stringMatching(/^[a-f0-9]{20}$/), requestId: expect.stringMatching(/^r-/), outputs: [] });
    expect(["waiting", "working"]).toContain(run.state);
    expect(rowsOf(ann.id)).toBe(before + 1);
    const end = (await done(run.id))!;
    expect(end).toMatchObject({ id: run.id, state: "done" });
    expect("progress" in end).toBe(false);
    expect(end.outputs).toHaveLength(1);
    expect(end.outputs[0]).toMatchObject({ kind: "image", contentType: "image/png", url: expect.stringMatching(/^\/api\/v1\/files\//) });
    expect(end.line).toBeUndefined();
    expect(end.continueUrl).toBeUndefined();
    const file = await call.file(end.outputs[0].url, asAnn());
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    // The run is the account's own, made by the app: its own pages list it with where it came from.
    const row = db().prepare("SELECT request_json FROM generations WHERE json_extract(request_json, '$.account') = ? ORDER BY created_at DESC LIMIT 1").get(ann.id) as { request_json: string };
    expect(JSON.parse(row.request_json)).toMatchObject({ account: ann.id, origin: { kind: "app", grant: annApp.grant.id } });
    expect(JSON.parse(row.request_json).requestId).toBeUndefined();
  });

  it("the same request id always answers with the same run: sent again, twice at once, and after a restart", async () => {
    const requestId = rid();
    const before = rowsOf(ann.id);
    const first = await call.start({ ...IMAGE, requestId }, asAnn());
    expect(first.status).toBe(201);
    const run = (await json<{ run: Run }>(first)).run;
    const again = await call.start({ ...IMAGE, requestId }, asAnn());
    expect(again.status).toBe(200);
    expect((await json<{ run: Run }>(again)).run.id).toBe(run.id);
    // Another body under the same id is still that run: the id decides, never the body.
    const other = await call.start({ ...IMAGE, prompt: "something else", requestId }, asAnn());
    expect((await json<{ run: Run }>(other)).run.id).toBe(run.id);
    expect(rowsOf(ann.id)).toBe(before + 1);

    // Two requests at the same moment: one makes the run, the other gets it.
    const twin = rid();
    const both = await Promise.all([call.start({ ...IMAGE, requestId: twin }, asAnn()), call.start({ ...IMAGE, requestId: twin }, asAnn())]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = await Promise.all(both.map(async (r) => (await json<{ run: Run }>(r)).run.id));
    expect(ids[0]).toBe(ids[1]);
    expect(rowsOf(ann.id)).toBe(before + 2);

    // Nothing of it is kept in memory only: with every count and kept answer forgotten, the id still has its run.
    resetRates();
    globalThis.__fuobeLinkRunViews?.clear();
    const late = await call.start({ ...IMAGE, requestId }, asAnn());
    expect(late.status).toBe(200);
    expect((await json<{ run: Run }>(late)).run.id).toBe(run.id);
    expect(rowsOf(ann.id)).toBe(before + 2);
    expect((db().prepare("SELECT COUNT(*) AS n FROM linked_runs WHERE account_id = ? AND request_id IN (?, ?)").get(ann.id, requestId, twin) as { n: number }).n).toBe(2);
    // Another account's same id is its own run.
    const beas = await call.start({ ...IMAGE, requestId }, asBea());
    expect(beas.status).toBe(201);
    expect((await json<{ run: Run }>(beas)).run.id).not.toBe(run.id);
  });

  it("a request id stays the same request after the app signs in again: the same install gets its run, no other app meets it", async () => {
    const apps = await import("@/server/account-apps");
    const cay = auth.createAccount("relink@example.com", "long enough");
    const first = await linkApp(cay.id, { installId: "relink-install" });
    const requestId = rid();
    const made = await call.start({ ...IMAGE, requestId }, { bearer: first.accessToken });
    expect(made.status).toBe(201);
    const run = (await json<{ run: Run }>(made)).run;
    await done(run.id, { bearer: first.accessToken });
    const rows = rowsOf(cay.id);
    // Linked again (the earlier link of the same install ends), and again after signing out: the same id is that run.
    const again = await linkApp(cay.id, { installId: "relink-install" });
    expect(apps.listGrants(cay.id).map((g) => g.id)).not.toContain(first.grant.id);
    const resent = await call.start({ ...IMAGE, requestId }, { bearer: again.accessToken });
    expect(resent.status).toBe(200);
    expect((await json<{ run: Run }>(resent)).run.id).toBe(run.id);
    expect(apps.endOwnGrant(again.grant.id)).toBe(true);
    const third = await linkApp(cay.id, { installId: "relink-install" });
    const late = await call.start({ ...IMAGE, prompt: "something else", requestId }, { bearer: third.accessToken });
    expect(late.status).toBe(200);
    expect((await json<{ run: Run }>(late)).run.id).toBe(run.id);
    expect(rowsOf(cay.id)).toBe(rows);
    // Its list goes on with the runs it asked for before.
    expect((await json<{ runs: Run[] }>(await call.list("", { bearer: third.accessToken }))).runs.map((r) => r.id)).toEqual([run.id]);

    // Another install of an app on the same account: the same id is its own request, and the first run isn't in its list.
    const other = await linkApp(cay.id, { installId: "relink-other" });
    const theirs = await call.start({ ...IMAGE, requestId }, { bearer: other.accessToken });
    expect(theirs.status).toBe(201);
    const theirRun = (await json<{ run: Run }>(theirs)).run;
    expect(theirRun.id).not.toBe(run.id);
    expect((await json<{ runs: Run[] }>(await call.list("", { bearer: other.accessToken }))).runs.map((r) => r.id)).toEqual([theirRun.id]);
    expect((await json<{ runs: Run[] }>(await call.list("", { bearer: third.accessToken }))).runs.map((r) => r.id)).toEqual([run.id]);
    await done(theirRun.id, { bearer: other.accessToken });

    // An app that names no install of its own can't be told from another app: its ids are its link's alone.
    const bare = await linkApp(cay.id, { installId: null });
    const bareRun = await call.start({ ...IMAGE, requestId }, { bearer: bare.accessToken });
    expect(bareRun.status).toBe(201);
    await done((await json<{ run: Run }>(bareRun)).run.id, { bearer: bare.accessToken });
    const bareAgain = await linkApp(cay.id, { installId: null });
    expect((await call.start({ ...IMAGE, requestId }, { bearer: bareAgain.accessToken })).status).toBe(201);
  });

  it("an app that names a new install id while linked keeps its request ids when it signs in again under that id", async () => {
    const apps = await import("@/server/account-apps");
    const cay = auth.createAccount("relink-moved@example.com", "long enough");
    const first = await linkApp(cay.id, { installId: "moved-from" });
    const requestId = rid();
    const made = await call.start({ ...IMAGE, requestId }, { bearer: first.accessToken });
    expect(made.status).toBe(201);
    const run = (await json<{ run: Run }>(made)).run;
    await done(run.id, { bearer: first.accessToken });
    // The app now sends another install id with its requests, and then signs in again with it.
    expect((await call.account({ bearer: first.accessToken, headers: { "x-fuobe-install": "moved-to" } })).status).toBe(200);
    const again = await linkApp(cay.id, { installId: "moved-to" });
    expect(apps.listGrants(cay.id).map((g) => g.id)).toEqual([again.grant.id]);
    const resent = await call.start({ ...IMAGE, requestId }, { bearer: again.accessToken });
    expect(resent.status).toBe(200);
    expect((await json<{ run: Run }>(resent)).run.id).toBe(run.id);
    expect((await json<{ runs: Run[] }>(await call.list("", { bearer: again.accessToken }))).runs.map((r) => r.id)).toEqual([run.id]);
  });

  it("a request the route doesn't take, a model this Fuobe doesn't know, and a run that goes elsewhere each say so", async () => {
    const before = rowsOf(ann.id);
    for (const body of [{ ...IMAGE }, { ...IMAGE, requestId: "short" }, { ...IMAGE, requestId: "has spaces in it" }, [], "text"]) {
      const r = await call.start(body, asAnn());
      expect(r.status).toBe(400);
      expect((await json<Refusal>(r)).code).toBe("invalid");
    }
    const notJson = await routes.runs.POST(new Request(`${SITE}/api/v1/runs`, { method: "POST", headers: { host: "localhost:3000", authorization: `Bearer ${annApp.accessToken}` }, body: "{not json" }));
    expect((await json<Refusal>(notJson)).code).toBe("invalid");
    const unknown = await call.start({ ...IMAGE, modelId: "a-model-from-next-year", requestId: rid() }, asAnn());
    expect(unknown.status).toBe(409);
    expect(await unknown.json()).toEqual({ error: v1.V1_ERRORS["update-app"], code: "update-app" });
    // An operation or an app this Fuobe doesn't know: the same answer as for a model it doesn't know.
    for (const more of [{ op: "an-operation-from-next-year" }, { presetId: "an-app-from-next-year" }]) {
      const newer = await call.start({ ...IMAGE, ...more, requestId: rid() }, asAnn());
      expect(newer.status, JSON.stringify(more)).toBe(409);
      expect(await newer.json(), JSON.stringify(more)).toEqual({ error: v1.V1_ERRORS["update-app"], code: "update-app" });
      expect((await json<Refusal>(await call.before({ ...IMAGE, ...more }, asAnn()))).code, JSON.stringify(more)).toBe("update-app");
    }
    // A field of the wrong kind, or a size out of range: the request is what to change, not the app.
    for (const params of [{ numOutputs: "three" }, { numOutputs: 99 }]) {
      const shape = await call.start({ ...IMAGE, params, requestId: rid() }, asAnn());
      expect(shape.status, JSON.stringify(params)).toBe(400);
      expect(await shape.json(), JSON.stringify(params)).toEqual({ error: v1.V1_ERRORS.invalid, code: "invalid" });
      expect((await call.before({ ...IMAGE, params }, asAnn())).status, JSON.stringify(params)).toBe(400);
    }
    // An operation this Fuobe knows and the model doesn't do: the request is what to change.
    const other = await call.start({ ...IMAGE, op: "i2v", requestId: rid() }, asAnn());
    expect(other.status).toBe(403);
    expect((await json<Refusal>(other)).code).toBe("declined");
    const loras = await call.start({ ...IMAGE, loras: [{ file: "x.safetensors", url: "https://huggingface.co/x/x.safetensors" }], requestId: rid() }, asAnn());
    expect(loras.status).toBe(409);
    const elsewhere = await json<Refusal>(loras);
    expect(elsewhere).toMatchObject({ error: v1.V1_ERRORS["not-here"], code: "not-here", label: "LoRAs run self-hosted", needs: { kind: "gpu" } });
    expect(Object.keys(elsewhere).sort()).toEqual(["code", "error", "label", "needs"]);
    const big = await call.start({ ...IMAGE, prompt: "x".repeat(9000), requestId: rid(), pad: "y".repeat(2 * 1024 * 1024) }, asAnn());
    expect(big.status).toBe(413);
    expect((await json<Refusal>(big)).code).toBe("too-big");
    // A file from somewhere else is not a stored file of the account's.
    const link = await call.start({ ...IMAGE, requestId: rid(), inputs: { images: ["https://example.com/a.png"] } }, asAnn());
    expect(link.status).toBe(400);
    expect((await json<Refusal>(link)).code).toBe("invalid");
    expect(rowsOf(ann.id)).toBe(before);
    // A refused request took no id: the same id works once the request does.
    const requestId = rid();
    expect((await call.start({ ...IMAGE, modelId: "a-model-from-next-year", requestId }, asAnn())).status).toBe(409);
    expect((await call.start({ ...IMAGE, requestId }, asAnn())).status).toBe(201);
  });

  it("a body nested far deeper than any run's is invalid at once, on the run and on its check, and nothing is logged", async () => {
    const before = rowsOf(ann.id);
    const warned = vi.spyOn(console, "warn");
    try {
      // Raw text: a body this deep can't be made with JSON.stringify.
      const deep = (n: number, requestId?: string) => `{"feature":"image","modelId":"oss-z-image-turbo","prompt":"a"${requestId ? `,"requestId":"${requestId}"` : ""},"params":{"extra":{"x":${"[".repeat(n)}${"]".repeat(n)}}}}`;
      const send = (path: string, text: string, route: { POST: (r: Request) => Promise<Response> }) =>
        route.POST(new Request(`${SITE}${path}`, { method: "POST", headers: { host: "localhost:3000", authorization: `Bearer ${annApp.accessToken}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }));
      for (const depth of [65, 50_000]) {
        const run = await send("/api/v1/runs", deep(depth, rid()), routes.runs);
        expect(run.status, String(depth)).toBe(400);
        expect(await run.json(), String(depth)).toEqual({ error: v1.V1_ERRORS.invalid, code: "invalid" });
        expect(run.headers.get("retry-after")).toBeNull();
        const check = await send("/api/v1/runs/check", deep(depth), routes.before);
        expect(check.status, String(depth)).toBe(400);
        expect((await json<Refusal>(check)).code).toBe("invalid");
      }
      expect(warned.mock.calls.filter((c) => String(c[0]).includes("linked app"))).toEqual([]);
      expect(rowsOf(ann.id)).toBe(before);
      // A few levels, as a real request nests, are read as they always were.
      const { nestedWithin, RUN_BODY_DEPTH } = await import("@/server/link-v1");
      expect(RUN_BODY_DEPTH).toBe(64);
      expect(nestedWithin({ a: { b: [1, { c: [] }] } }, 5)).toBe(true);
      expect(nestedWithin({ a: { b: [1, { c: [] }] } }, 4)).toBe(false);
      expect(nestedWithin(JSON.parse(`${"[".repeat(64)}${"]".repeat(64)}`), 64)).toBe(true);
      expect(nestedWithin(JSON.parse(`${"[".repeat(65)}${"]".repeat(65)}`), 64)).toBe(false);
    } finally {
      warned.mockRestore();
    }
  });

  it("a run for an account whose own GPU doesn't answer says the person has something to do, not to try again", async () => {
    const cay = auth.createAccount("own-gpu-quiet@example.com", "long enough");
    // Its own GPU, at an address nothing answers on.
    const quiet = http.createServer();
    const port = await listenOnFreePort(quiet);
    await new Promise<void>((r) => quiet.close(() => r()));
    auth.setAccountGpu(cay.id, { url: `http://127.0.0.1:${port}` });
    globalThis.__fuobeAccountGpus?.clear();
    const o = { bearer: (await linkApp(cay.id)).accessToken };
    const r = await call.start({ ...IMAGE, requestId: rid() }, o);
    expect(r.status).toBe(409);
    expect(r.headers.get("retry-after")).toBeNull();
    const body = await json<Refusal>(r);
    expect(body).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { text: expect.any(String) }, accountUrl: `${SITE}/settings#account` });
    expect(rowsOf(cay.id)).toBe(0);
  });

  it("a run is stopped by its app, once, and stays stopped", async () => {
    comfy.opts.delayMs = 20_000;
    const run = await started();
    expect(["waiting", "working"]).toContain((await read(run.id)).state);
    const r = await call.cancel(run.id, asAnn());
    expect(r.status).toBe(200);
    expect((await json<{ run: Run }>(r)).run).toMatchObject({ id: run.id, state: "stopped", outputs: [] });
    expect((await json<{ run: Run }>(await call.cancel(run.id, asAnn()))).run.state).toBe("stopped");
    expect((await read(run.id)).state).toBe("stopped");
    const none = await call.cancel("0".repeat(20), asAnn());
    expect(none.status).toBe(404);
    expect((await call.run("not-an-id", asAnn())).status).toBe(404);
  });

  it("an app lists the runs it asked for, oldest first, from a cursor", async () => {
    const cay = auth.createAccount("list@example.com", "long enough");
    const app = await linkApp(cay.id);
    const second = await linkApp(cay.id, { installId: "install-b" });
    const o = { bearer: app.accessToken };
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push((await started({}, o)).id);
    const first = await json<{ runs: Run[]; cursor: string; more: boolean }>(await call.list("?count=2", o));
    expect(first.runs.map((r) => r.id)).toEqual(made.slice(0, 2));
    expect(first.more).toBe(true);
    const next = await json<{ runs: Run[]; cursor: string; more: boolean }>(await call.list(`?count=2&after=${first.cursor}`, o));
    expect(next.runs.map((r) => r.id)).toEqual(made.slice(2));
    expect(next.more).toBe(false);
    const end = await json<{ runs: Run[]; cursor: string; more: boolean }>(await call.list(`?after=${next.cursor}`, o));
    expect(end).toEqual({ runs: [], cursor: next.cursor, more: false });
    // Another app of the same account lists its own runs only, and still reads a run by its id.
    expect((await json<{ runs: Run[] }>(await call.list("", { bearer: second.accessToken }))).runs).toEqual([]);
    expect((await call.run(made[0], { bearer: second.accessToken })).status).toBe(200);
    for (const q of ["?after=NOPE!", "?count=0", "?count=101", "?count=x"]) {
      const r = await call.list(q, o);
      expect(r.status, q).toBe(400);
      expect((await json<Refusal>(r)).code, q).toBe("invalid");
    }
    // A run the account deleted in its browser is gone for the app; the request id is still taken.
    const gone = await started({}, o);
    await done(gone.id, o);
    const { deleteForever } = await import("@/server/library");
    const ids = JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(gone.id) as { generation_ids: string }).generation_ids) as string[];
    await deleteForever(ids);
    globalThis.__fuobeLinkRunViews?.clear();
    expect((await call.run(gone.id, o)).status).toBe(404);
    expect((await json<{ runs: Run[] }>(await call.list("", o))).runs.map((r) => r.id)).not.toContain(gone.id);
    const resent = await call.start({ ...IMAGE, requestId: gone.requestId }, o);
    expect(resent.status).toBe(404);
    expect((await json<Refusal>(resent)).code).toBe("not-found");
    // The account deleted: its request ids go with it.
    await purgeAccount(cay.id);
    expect((db().prepare("SELECT COUNT(*) AS n FROM linked_runs WHERE account_id = ?").get(cay.id) as { n: number }).n).toBe(0);
  });

  it("an app's cursor names its own last run only: other accounts' runs never show in it", async () => {
    type Page = { runs: Run[]; cursor: string; more: boolean };
    const cay = auth.createAccount("cursor-a@example.com", "long enough");
    const dee = auth.createAccount("cursor-b@example.com", "long enough");
    const a = { bearer: (await linkApp(cay.id)).accessToken };
    const b = { bearer: (await linkApp(dee.id)).accessToken };
    expect(await json<Page>(await call.list("", a))).toEqual({ runs: [], cursor: "", more: false });
    const one = await started({}, a);
    const first = await json<Page>(await call.list("", a));
    expect(first.cursor).toBe(`${one.createdAt.toString(36)}.${one.id}`);
    // Another account makes runs meanwhile: the app's place in its own list is where it was.
    await started({}, b);
    await started({}, b);
    expect(await json<Page>(await call.list(`?after=${first.cursor}`, a))).toEqual({ runs: [], cursor: first.cursor, more: false });
    const two = await started({}, a);
    const next = await json<Page>(await call.list(`?after=${first.cursor}`, a));
    expect(next.runs.map((r) => r.id)).toEqual([two.id]);
    expect(next.cursor).toBe(`${two.createdAt.toString(36)}.${two.id}`);
    // A cursor from somewhere else is only a place in the app's own list; one that isn't a cursor is refused.
    const other = await json<Page>(await call.list(`?after=${first.cursor}`, b));
    expect(other.runs.every((r) => r.id !== one.id && r.id !== two.id)).toBe(true);
    const made = await call.list(`?after=${(0).toString(36)}.${"0".repeat(20)}`, a);
    expect((await json<Page>(made)).runs.map((r) => r.id)).toEqual([one.id, two.id]);
    for (const q of ["?after=7", "?after=zz.zz", `?after=${"1".repeat(12)}.${"a".repeat(20)}`]) expect((await call.list(q, a)).status, q).toBe(400);
  });

  it("a list never walks runs that are gone: full pages, and the ids are free again after a while", async () => {
    const links = await import("@/server/link-runs");
    const { deleteForever } = await import("@/server/library");
    const cay = auth.createAccount("gone@example.com", "long enough");
    const app = await linkApp(cay.id);
    const o = { bearer: app.accessToken };
    const made: Run[] = [];
    for (let i = 0; i < 5; i++) {
      made.push(await started({}, o));
      await done(made[i].id, o);
    }
    const rowsOfRun = (id: string) => JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
    for (const r of made.slice(0, 3)) await deleteForever(rowsOfRun(r.id));
    globalThis.__fuobeLinkRunViews?.clear();
    const page = await json<{ runs: Run[]; cursor: string; more: boolean }>(await call.list("?count=1", o));
    expect(page.runs.map((r) => r.id)).toEqual([made[3].id]);
    expect(page.more).toBe(true);
    const rest = await json<{ runs: Run[]; more: boolean }>(await call.list(`?count=1&after=${page.cursor}`, o));
    expect(rest.runs.map((r) => r.id)).toEqual([made[4].id]);
    expect(rest.more).toBe(false);
    // Rows whose runs are gone stay a while (the same id is the same request), then leave.
    const count = () => (db().prepare("SELECT COUNT(*) AS n FROM linked_runs WHERE grant_id = ?").get(app.grant.id) as { n: number }).n;
    expect(links.forgetGoneLinkRuns()).toBe(0);
    expect(count()).toBe(5);
    expect(links.forgetGoneLinkRuns(Date.now() + links.GONE_KEEP_MS + 1000)).toBe(3);
    expect(count()).toBe(2);
    // (This Fuobe's own note of a press lasts a day: long gone by then.)
    db().prepare("DELETE FROM run_requests WHERE account = ?").run(cay.id);
    const again = await call.start({ ...IMAGE, requestId: made[0].requestId }, o);
    expect(again.status).toBe(201);
  });

  it("an app's runs are read along their indexes, from where the last read stopped", async () => {
    const links = await import("@/server/link-runs");
    const plan = (sql: string, ...args: unknown[]) => (db().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((r) => r.detail);
    // A page of the list starts at its cursor, within the app's own rows (by its key, across its links).
    const list = plan(links.LINK_RUN_SQL.list, "k", 1, "x", "a", 51);
    expect(list[0]).toMatch(/^SEARCH linked_runs USING INDEX linked_runs_app_list \(app_key=\? AND \(created_at,id\)>\(\?,\?\)\)$/);
    expect(list.join("\n")).not.toMatch(/TEMP B-TREE|SCAN (linked_runs|g|t)\b/);
    // A part of the walk that forgets gone runs starts where the last part stopped.
    const part = plan(links.LINK_RUN_SQL.part, 1, "x", 2, 500);
    expect(part[0]).toMatch(/^SEARCH l USING INDEX linked_runs_at \(\(created_at,id\)>\(\?,\?\) AND created_at<\?\)$/);
    expect(part.join("\n")).not.toMatch(/TEMP B-TREE|SCAN (l|g)\b/);
    // A run that is made again is found by its row, not by reading the account's runs.
    const holders = plan(links.LINK_RUN_SQL.holders(2), "a", "x", "y").join("\n");
    expect(holders).toMatch(/SEARCH r USING PRIMARY KEY \(generation_id=\?\)/);
    expect(holders).toMatch(/SEARCH l USING INDEX sqlite_autoindex_linked_runs_1 \(id=\?\)/);
    expect(holders).not.toMatch(/SCAN|json_each/);
  });

  it("runs that are gone leave a part at a time as apps ask for runs, never in the step that makes one", async () => {
    const links = await import("@/server/link-runs");
    const cay = auth.createAccount("gone-parts@example.com", "long enough");
    const app = await linkApp(cay.id);
    const o = { bearer: app.accessToken };
    const kept = await done((await started({}, o)).id, o);
    const long = Date.now() - links.GONE_KEEP_MS - 60_000;
    db().prepare("UPDATE linked_runs SET created_at = ? WHERE id = ?").run(long + 700, kept!.id);
    // Many runs asked for long ago, none of whose rows are stored any more; and the run above, as old, still there.
    const add = db().prepare("INSERT INTO linked_runs (id, account_id, grant_id, request_id, generation_ids, created_at) VALUES (?, ?, ?, ?, ?, ?)");
    const rowOf = db().prepare("INSERT INTO linked_run_rows (generation_id, run_id) VALUES (?, ?)");
    db().transaction(() => {
      for (let i = 0; i < 1200; i++) {
        add.run(`gone${i}`, cay.id, app.grant.id, `old-${i}`, JSON.stringify([`row-gone-${i}`]), long + i);
        rowOf.run(`row-gone-${i}`, `gone${i}`);
      }
    })();
    const left = () => (db().prepare("SELECT COUNT(*) AS n FROM linked_runs WHERE id LIKE 'gone%'").get() as { n: number }).n;
    const sweep = () => globalThis.__fuobeLinkRunsSweep!;
    // The step that makes a run (the claim and the rows kept with it) forgets nothing, whenever a walk last ran.
    globalThis.__fuobeLinkRunsSweep = undefined;
    const ask = { accountId: cay.id, grantId: app.grant.id, appKey: app.grant.appKey, requestId: rid() };
    const asked = new Request(`${SITE}/api/generations`, { method: "POST" });
    links.askLinkRun(asked, ask);
    const first = left();
    expect(first).toBeLessThan(1200);
    expect(first).toBeGreaterThan(0);
    globalThis.__fuobeLinkRunsSweep = undefined;
    const claim = links.linkClaimOf(asked)!;
    expect(claim.claim()).toBe(true);
    claim.keep([]);
    expect(left()).toBe(first);
    expect(globalThis.__fuobeLinkRunsSweep).toBeUndefined();
    db().prepare("DELETE FROM linked_runs WHERE grant_id = ? AND request_id = ?").run(app.grant.id, ask.requestId);
    // Each ask for a run, a few seconds apart, takes the next part from where the last one stopped.
    globalThis.__fuobeLinkRunsSweep = { at: 0, after: null, doneAt: 0 };
    const parts: number[] = [];
    for (let i = 0; i < 6 && left() > 0; i++) {
      const before = left();
      links.askLinkRun(new Request(`${SITE}/api/generations`, { method: "POST" }), { ...ask, requestId: rid() });
      parts.push(before - left());
      // Asked again at once: nothing more leaves yet.
      links.askLinkRun(new Request(`${SITE}/api/generations`, { method: "POST" }), { ...ask, requestId: rid() });
      expect(left()).toBe(before - parts.at(-1)!);
      if (sweep().after) sweep().at -= 6000;
    }
    expect(left()).toBe(0);
    expect(parts.length).toBeGreaterThan(1);
    expect(Math.max(...parts)).toBeLessThanOrEqual(500);
    // The walk is over: it starts again an hour later, not before. The run whose rows are stored stays, with its rows.
    expect(sweep().after).toBeNull();
    add.run("gone-late", cay.id, app.grant.id, "old-late", "[]", long);
    links.askLinkRun(new Request(`${SITE}/api/generations`, { method: "POST" }), { ...ask, requestId: rid() });
    expect(left()).toBe(1);
    sweep().doneAt -= 61 * 60_000;
    links.askLinkRun(new Request(`${SITE}/api/generations`, { method: "POST" }), { ...ask, requestId: rid() });
    expect(left()).toBe(0);
    expect((db().prepare("SELECT COUNT(*) AS n FROM linked_run_rows WHERE generation_id LIKE 'row-gone-%'").get() as { n: number }).n).toBe(0);
    expect((await call.run(kept!.id, o)).status).toBe(200);
    expect((db().prepare("SELECT COUNT(*) AS n FROM linked_run_rows WHERE run_id = ?").get(kept!.id) as { n: number }).n).toBe(1);
  });

  it("a request id is the app's own: the account's browser and its other apps never meet it", async () => {
    const cay = auth.createAccount("ids@example.com", "long enough");
    const cookie = `${auth.SESSION_COOKIE}=${auth.createSession(cay.id).value}`;
    const first = await linkApp(cay.id);
    const second = await linkApp(cay.id, { installId: "install-b" });
    const requestId = rid();
    // The browser presses Run with an id, and an app sends the same one: two runs.
    const text = JSON.stringify({ ...IMAGE, requestId });
    const press = await routes.generations.POST(
      new Request(`${SITE}/api/generations`, { method: "POST", headers: { host: "localhost:3000", cookie, "sec-fetch-site": "same-origin", origin: SITE, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }),
    );
    expect(press.status).toBe(201);
    const pressed = (await json<{ items: { id: string }[] }>(press)).items.map((g) => g.id);
    const one = await call.start({ ...IMAGE, requestId }, { bearer: first.accessToken });
    expect(one.status).toBe(201);
    const mine = (await json<{ run: Run }>(one)).run;
    const rowsOfRun = (id: string) => JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
    expect(rowsOfRun(mine.id).some((id) => pressed.includes(id))).toBe(false);
    // Another app of the same account with the same id: its own run.
    const two = await call.start({ ...IMAGE, prompt: "another", requestId }, { bearer: second.accessToken });
    expect(two.status).toBe(201);
    const theirs = (await json<{ run: Run }>(two)).run;
    expect(theirs.id).not.toBe(mine.id);
    expect(rowsOfRun(theirs.id)).not.toEqual(rowsOfRun(mine.id));
    expect(rowsOf(cay.id)).toBe(3);
    // Each app's own id still answers with its own run.
    expect((await json<{ run: Run }>(await call.start({ ...IMAGE, requestId }, { bearer: first.accessToken }))).run.id).toBe(mine.id);
    expect((await json<{ run: Run }>(await call.start({ ...IMAGE, requestId }, { bearer: second.accessToken }))).run.id).toBe(theirs.id);
  });

  it("two requests with one id at the same moment on the account's own GPU: the id is taken once, as the run is made", async () => {
    const cay = auth.createAccount("own-gpu@example.com", "long enough");
    auth.setAccountGpu(cay.id, { url: comfy.url });
    const o = { bearer: (await linkApp(cay.id)).accessToken };
    const requestId = rid();
    const both = await Promise.all([call.start({ ...IMAGE, place: "own", requestId }, o), call.start({ ...IMAGE, place: "own", requestId }, o)]);
    expect(both.map((r) => r.status).sort(), JSON.stringify(await Promise.all(both.map((r) => r.clone().json())))).toEqual([200, 201]);
    const ids = await Promise.all(both.map(async (r) => (await json<{ run: Run }>(r)).run.id));
    expect(ids[0]).toBe(ids[1]);
    expect(rowsOf(cay.id)).toBe(1);
    auth.setAccountGpu(cay.id, null);
  });

  it("a run this Fuobe makes again by itself goes on as the same run for its app", async () => {
    const links = await import("@/server/link-runs");
    const cay = auth.createAccount("follow@example.com", "long enough");
    const o = { bearer: (await linkApp(cay.id)).accessToken };
    comfy.opts.delayMs = 20_000;
    const run = await started({}, o);
    const rowsOfRun = (id: string) => JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
    const old = rowsOfRun(run.id);
    expect((await json<{ run: Run }>(await call.cancel(run.id, o))).run.state).toBe("stopped");
    // The rows made in its place (here: another run of the account's) join it, and the stopped ones leave it.
    comfy.opts.delayMs = 0;
    const other = await started({}, o);
    const fresh = rowsOfRun(other.id);
    links.linkRunsFollow(cay.id, old, fresh);
    globalThis.__fuobeLinkRunViews?.clear();
    expect(rowsOfRun(run.id)).toEqual(fresh);
    const now = await done(run.id, o);
    expect(now).toMatchObject({ id: run.id, requestId: run.requestId, state: "done" });
    expect(now!.outputs).toHaveLength(1);
    // Another account's rows are never followed.
    links.linkRunsFollow(ann.id, fresh, old);
    expect(rowsOfRun(run.id)).toEqual(fresh);
    // While a row is being made again in another place, the run hasn't ended.
    const row = (await import("@/server/generations")).getGeneration(fresh[0])!;
    const ref = { id: run.id, requestId: run.requestId, createdAt: run.createdAt };
    expect(v1.v1Run(ref, [{ ...row, status: "failed", moving: true }])).toMatchObject({ state: "working" });
    expect(v1.v1Run(ref, [{ ...row, status: "failed" }])!.state).toBe("did-not-finish");
  });
});

describe("what this Fuobe says before a run, and in the account menu, with nothing set up to say it", () => {
  it("the check before a run answers the one shape with nothing to show, and Run on", async () => {
    const before = rowsOf(ann.id);
    const r = await call.before({ ...IMAGE }, asAnn());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const check = await json<import("@/lib/link-lines").V1Check>(r);
    expect(check).toEqual({ run: true, lines: [], line: { place: expect.any(Number) } });
    // An id or a value sent back by mistake changes nothing: nothing is made, and no id is taken.
    const requestId = rid();
    expect(await (await call.before({ ...IMAGE, requestId, shown: { any: "thing" } }, asAnn())).json()).toEqual(check);
    expect(rowsOf(ann.id)).toBe(before);
    expect((await call.start({ ...IMAGE, requestId }, asAnn())).status).toBe(201);
    // A run these GPUs don't take: Run is off, with the label its own pages show and what it runs on.
    const loras = await json<import("@/lib/link-lines").V1Check>(await call.before({ ...IMAGE, loras: [{ file: "x.safetensors", url: "https://huggingface.co/x/x.safetensors" }] }, asAnn()));
    expect(loras).toMatchObject({ run: false, lines: [{ text: "LoRAs run self-hosted" }], needs: { kind: "gpu" } });
    expect(loras.shown).toBeUndefined();
    expect(loras.line).toBeUndefined();
    // What the run itself would be refused for is refused here the same way.
    const unknown = await call.before({ ...IMAGE, modelId: "a-model-from-next-year" }, asAnn());
    expect(unknown.status).toBe(409);
    expect((await json<Refusal>(unknown)).code).toBe("update-app");
    for (const body of [[], "text", null]) expect((await json<Refusal>(await call.before(body, asAnn()))).code).toBe("invalid");
    const big = await call.before({ ...IMAGE, pad: "y".repeat(2 * 1024 * 1024) }, asAnn());
    expect(big.status).toBe(413);
  });

  it("with hosted runs off, the check has nothing to show, as this Fuobe's own page; the run and the catalog say where it runs", async () => {
    delete process.env.FUOBE_HOSTED_RUNS;
    try {
      const r = await call.before({ ...IMAGE }, asAnn());
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ run: true, lines: [] });
      const run = await call.start({ ...IMAGE, requestId: rid() }, asAnn());
      expect(run.status).toBe(409);
      expect((await json<Refusal>(run)).code).toBe("not-here");
    } finally {
      process.env.FUOBE_HOSTED_RUNS = "1";
    }
  });

  it("the account menu has no lines", async () => {
    const r = await call.balance(asAnn());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ lines: [] });
    expect(await (await routes.balance.GET(appRequest("/api/v1/balance?zone=Asia/Kolkata", asAnn()))).json()).toEqual({ lines: [] });
  });
});

describe("a run's events", () => {
  it("the stream sends the run as it changes, ends with its last state, and goes on from Last-Event-ID", async () => {
    comfy.opts.delayMs = 1500;
    const run = await started();
    const open = await call.events(run.id, asAnn());
    expect(open.status).toBe(200);
    expect(open.headers.get("content-type")).toMatch(/^text\/event-stream/);
    // The app reads the first event and loses the connection.
    const first = await readEvents(open, { until: () => true });
    expect(first.events).toHaveLength(1);
    expect(first.events[0].event).toBe("run");
    expect(first.events[0].id).toMatch(/^[a-f0-9]{16}$/);
    const seen = (first.events[0].data as { run: Run }).run;
    expect(seen.id).toBe(run.id);
    expect(["waiting", "working"]).toContain(seen.state);
    // It opens the stream again from there: what it has isn't sent again, and the stream ends with the run done.
    const rest = await readEvents(await call.events(run.id, { ...asAnn(), headers: { "last-event-id": first.events[0].id! } }), { maxMs: 30_000 });
    expect(rest.ended).toBe(true);
    expect(rest.events.length).toBeGreaterThan(0);
    expect(rest.events.map((e) => e.id)).not.toContain(first.events[0].id);
    const last = (rest.events.at(-1)!.data as { run: Run }).run;
    expect(last.state).toBe("done");
    expect(last.outputs).toHaveLength(1);
    expect(last).toEqual(await read(run.id));
    // Opened once more after the end, with or without the last id: the last state, and the stream ends.
    for (const headers of [{}, { "last-event-id": rest.events.at(-1)!.id! }] as Record<string, string>[]) {
      const after = await readEvents(await call.events(run.id, { ...asAnn(), headers }), { maxMs: 5000 });
      expect(after.ended).toBe(true);
      expect(after.events).toHaveLength(1);
      expect((after.events[0].data as { run: Run }).run.state).toBe("done");
    }
  });

  it("a stream ends when its app goes away, and holds no place after; a run, an app, an account, an address and this Fuobe each keep only so many open", async () => {
    const { V1_STREAM_CAPS } = await import("@/server/link-v1");
    const caps = { ...V1_STREAM_CAPS };
    expect(caps).toEqual({ run: 2, app: 8, account: 16, address: 16, install: 64 });
    comfy.opts.delayMs = 20_000;
    const cay = auth.createAccount("stream@example.com", "long enough");
    const app = await linkApp(cay.id);
    const o = { bearer: app.accessToken };
    const run = await started({}, o);
    const count = (key: string) => globalThis.__fuobeRateBusy?.get(key) ?? 0;
    const busy = () => count(`v1:events:${app.grant.id}`);
    const all = () => count(`v1:events:account:${cay.id}`);
    const install = () => count("v1:events:install");
    const open: Response[] = [];
    const closeAll = async () => {
      for (const r of open.splice(0)) await r.body!.cancel();
      expect(await until(() => install() === 0)).toBe(true);
    };
    const tooMany = async (r: Response, retryAfter: number) => {
      expect(r.status).toBe(429);
      expect(await json<Refusal>(r)).toEqual({ error: v1.V1_ERRORS["too-many"], code: "too-many" });
      expect(r.headers.get("retry-after")).toBe(String(retryAfter));
    };
    try {
      const gone = await readEvents(await call.events(run.id, o), { until: () => true });
      expect(gone.events).toHaveLength(1);
      expect(await until(() => busy() === 0)).toBe(true);
      // One run: two streams (the second is room to open a new one before the old one is seen to be gone), for all of
      // the account's apps together.
      const other = await linkApp(cay.id, { installId: "install-b" });
      for (let i = 0; i < 2; i++) open.push(await call.events(run.id, o));
      expect(open.map((r) => r.status)).toEqual([200, 200]);
      await tooMany(await call.events(run.id, o), 15);
      await tooMany(await call.events(run.id, { bearer: other.accessToken }), 15);
      expect(count(`v1:events:${other.grant.id}`)).toBe(0);
      expect(install()).toBe(2);
      await closeAll();
      // One app: eight; all of an account's apps together: sixteen. (The run's own cap is lifted to show them.)
      V1_STREAM_CAPS.run = 1000;
      for (let i = 0; i < 8; i++) open.push(await call.events(run.id, o));
      expect(busy()).toBe(8);
      await tooMany(await call.events(run.id, o), 15);
      for (let i = 0; i < 8; i++) open.push(await call.events(run.id, { bearer: other.accessToken }));
      expect(all()).toBe(16);
      const third = await linkApp(cay.id, { installId: "install-c" });
      await tooMany(await call.events(run.id, { bearer: third.accessToken }), 30);
      expect(count(`v1:events:${third.grant.id}`)).toBe(0);
      expect(open.every((r) => r.status === 200)).toBe(true);
      await closeAll();
      expect(busy() + all()).toBe(0);
      // This whole Fuobe: past its cap, another account's app is told to come back too, and nothing is counted for it.
      V1_STREAM_CAPS.install = 3;
      const dee = auth.createAccount("stream-other@example.com", "long enough");
      const deeApp = await linkApp(dee.id);
      const deeRun = await started({}, { bearer: deeApp.accessToken });
      open.push(await call.events(run.id, o), await call.events(run.id, o), await call.events(deeRun.id, { bearer: deeApp.accessToken }));
      expect(open.map((r) => r.status)).toEqual([200, 200, 200]);
      await tooMany(await call.events(deeRun.id, { bearer: deeApp.accessToken }), 30);
      expect(count(`v1:events:account:${dee.id}`)).toBe(1);
      expect(install()).toBe(3);
      await closeAll();
      const back = await call.events(deeRun.id, { bearer: deeApp.accessToken });
      expect(back.status).toBe(200);
      open.push(back);
      await closeAll();
      Object.assign(V1_STREAM_CAPS, { install: caps.install, address: 2 });
      // One address, behind a trusted proxy: many accounts from it hold no more than its cap; another address is free.
      process.env.FUOBE_TRUST_PROXY = "1";
      const from = (ip: string, bearer: string) => ({ bearer, headers: { "x-forwarded-for": ip } });
      open.push(await call.events(run.id, from("203.0.113.7", app.accessToken)), await call.events(deeRun.id, from("203.0.113.7", deeApp.accessToken)));
      expect(open.map((r) => r.status)).toEqual([200, 200]);
      await tooMany(await call.events(run.id, from("203.0.113.7", other.accessToken)), 30);
      const elsewhere = await call.events(run.id, from("198.51.100.4", other.accessToken));
      expect(elsewhere.status).toBe(200);
      open.push(elsewhere);
      await closeAll();
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
      Object.assign(V1_STREAM_CAPS, caps);
      for (const r of open) await r.body?.cancel().catch(() => {});
      await call.cancel(run.id, o);
    }
  });

  it("a run that has ended holds no stream: its last state is sent at once, whatever is open, and the stream ends", async () => {
    const { V1_STREAM_CAPS, streamLookMs, V1_STREAM } = await import("@/server/link-v1");
    const caps = { ...V1_STREAM_CAPS };
    try {
      comfy.opts.delayMs = 0;
      const cay = auth.createAccount("stream-ended@example.com", "long enough");
      const app = await linkApp(cay.id);
      const o = { bearer: app.accessToken };
      const run = await started({}, o);
      await done(run.id, o);
      // Every place is taken: a run that has ended still answers with its last state, and holds none.
      V1_STREAM_CAPS.install = 0;
      const last = await readEvents(await call.events(run.id, o), { maxMs: 5000 });
      expect(last.ended).toBe(true);
      expect(last.events.map((e) => (e.data as { run: Run }).run.state)).toEqual(["done"]);
      expect(globalThis.__fuobeRateBusy?.get("v1:events:install") ?? 0).toBe(0);
      // A run that waits or works is told to come back while no place is free.
      comfy.opts.delayMs = 20_000;
      const going = await started({}, o);
      const refused = await call.events(going.id, o);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      await call.cancel(going.id, o);
    } finally {
      Object.assign(V1_STREAM_CAPS, caps);
    }
    // The pace: a stream lasts a quarter of an hour, and looks at its run every 3 s while it is new, every 10 s after.
    expect(V1_STREAM.mostMs).toBe(15 * 60_000);
    const now = Date.now();
    expect(streamLookMs(now - 30_000, now)).toBe(3000);
    expect(streamLookMs(now - 9 * 60_000, now)).toBe(3000);
    expect(streamLookMs(now - 11 * 60_000, now)).toBe(10_000);
  });

  it("a stream ends when its token stops being live, when the server stops, and when the run's rows are deleted", async () => {
    const { V1_STREAM } = await import("@/server/link-v1");
    const was = { ...V1_STREAM };
    V1_STREAM.recheckMs = 50;
    try {
      comfy.opts.delayMs = 20_000;
      const cay = auth.createAccount("stream-ends@example.com", "long enough");
      const app = await linkApp(cay.id);
      const o = { bearer: app.accessToken };
      const run = await started({}, o);
      const busy = () => globalThis.__fuobeRateBusy?.get(`v1:events:${app.grant.id}`) ?? 0;
      // The token passes its hour while the stream is open.
      const first = await call.events(run.id, o);
      db().prepare("UPDATE account_app_tokens SET expires_at = ? WHERE grant_id = ? AND kind = 'access'").run(Date.now() - 1000, app.grant.id);
      const ended = await readEvents(first, { maxMs: 15_000 });
      expect(ended.ended).toBe(true);
      expect(ended.events.every((e) => !v1.finalState((e.data as { run: Run }).run.state))).toBe(true);
      expect(busy()).toBe(0);
      expect((await call.events(run.id, o)).status).toBe(401);
      // With a fresh token the app opens it again; the server starts stopping, and every stream ends.
      const fresh = apps.refreshTokens(app.refreshToken, () => true);
      if (!fresh.ok) throw new Error("no fresh token");
      const again = { bearer: fresh.tokens.accessToken };
      const second = await call.events(run.id, again);
      expect(second.status).toBe(200);
      const start = await readEvents(second, { until: () => true, maxMs: 5000 });
      expect(start.events).toHaveLength(1);
      const open = await call.events(run.id, again);
      expect(busy()).toBe(1);
      for (const stop of [...(globalThis.__fuobeShutdown?.stops ?? [])]) stop();
      expect((await readEvents(open, { maxMs: 5000 })).ended).toBe(true);
      expect(busy()).toBe(0);
      // The account deletes the run in its browser while a stream is open: the stream ends, and a read says it is gone.
      const third = await call.events(run.id, again);
      await call.cancel(run.id, again);
      const { deleteForever } = await import("@/server/library");
      await deleteForever(JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(run.id) as { generation_ids: string }).generation_ids) as string[]);
      const gone = await readEvents(third, { maxMs: 15_000 });
      expect(gone.ended).toBe(true);
      expect(busy()).toBe(0);
      globalThis.__fuobeLinkRunViews?.clear();
      expect((await call.run(run.id, again)).status).toBe(404);
      expect((await call.events(run.id, again)).status).toBe(404);
    } finally {
      Object.assign(V1_STREAM, was);
    }
  });

  it("a stream its app doesn't read keeps only a few events, then ends and holds no place", async () => {
    comfy.opts.delayMs = 20_000;
    const cay = auth.createAccount("stream-unread@example.com", "long enough");
    const app = await linkApp(cay.id);
    const o = { bearer: app.accessToken };
    const run = await started({}, o);
    const row = (JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(run.id) as { generation_ids: string }).generation_ids) as string[])[0];
    const busy = () => globalThis.__fuobeRateBusy?.get(`v1:events:${app.grant.id}`) ?? 0;
    const { V1_STREAM } = await import("@/server/link-v1");
    const was = { ...V1_STREAM };
    Object.assign(V1_STREAM, { lookMs: 10, pingMs: 5 });
    try {
      const unread = await call.events(run.id, o);
      expect(unread.status).toBe(200);
      expect(busy()).toBe(1);
      // Nobody reads. The run changes many times, and the stream looks at it each time.
      let changes = 0;
      for (; changes < 300 && busy() === 1; changes++) {
        db().prepare("UPDATE generations SET status = 'running', progress = ? WHERE id = ?").run((changes % 100) / 100, row);
        globalThis.__fuobeLinkRunViews?.clear();
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(busy()).toBe(0);
      expect(changes).toBeLessThan(300);
      // What was kept for the app: no more pieces than the stream's cap, none of them a ping, and the stream is over.
      const reader = unread.body!.getReader();
      const pieces: string[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pieces.push(new TextDecoder().decode(value));
      }
      expect(pieces.length).toBeLessThanOrEqual(was.queued);
      expect(pieces.length).toBeGreaterThan(2);
      expect(pieces.some((p) => p.startsWith(": ping"))).toBe(false);
      const ids = pieces.map((p) => /^id: ([a-f0-9]{16})$/m.exec(p)?.[1]).filter(Boolean) as string[];
      expect(ids.length).toBe(pieces.length - 1);
      // The app opens it again from the last event it has, reads, and is sent the run as it is now.
      db().prepare("UPDATE generations SET progress = 0.995 WHERE id = ?").run(row);
      globalThis.__fuobeLinkRunViews?.clear();
      const again = await readEvents(await call.events(run.id, { ...o, headers: { "last-event-id": ids.at(-1)! } }), { until: () => true, maxMs: 5000 });
      expect(again.events).toHaveLength(1);
      expect((again.events[0].data as { run: Run }).run.id).toBe(run.id);
      expect(await until(() => busy() === 0)).toBe(true);
      // An app that reads is sent pings while nothing changes, and its stream goes on.
      Object.assign(V1_STREAM, { lookMs: 0, pingMs: 5 });
      const read = await call.events(run.id, o);
      const live = read.body!.getReader();
      let text = "";
      for (let i = 0; i < 40 && (text.match(/: ping/g) ?? []).length < 20; i++) text += new TextDecoder().decode((await live.read()).value);
      expect((text.match(/: ping/g) ?? []).length).toBeGreaterThanOrEqual(20);
      expect(busy()).toBe(1);
      await live.cancel();
      expect(await until(() => busy() === 0)).toBe(true);
    } finally {
      Object.assign(V1_STREAM, was);
      await call.cancel(run.id, o);
    }
  });
});
