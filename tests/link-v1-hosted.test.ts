import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_POLICY, startFakeBilling, type FakeBilling } from "./helpers/fake-billing";
import { appRequest, linkApp, params, readEvents, SITE, until, type AppCall } from "./helpers/link-v1";
import { FREE_RUNS_POLICY, startStandInBilling, type StandInBilling } from "./helpers/standin-billing";
import { tempDir } from "./helpers/temp-dir";

/**
 * A linked app's run on this install's GPUs (hosted runs, with a billing service set): it is the account's own run, so
 * it meets every check the same run meets from the account's browser, and the service is asked the same things for the
 * same account. A run that is taken and held for a step the person takes in a browser gives the app the address to
 * open and nothing else. The service here is a stand-in, and the GPUs are a stand-in worker that takes no job.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 60_000 });

const dir = tempDir("fuobe-link-v1-hosted-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:7";
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
for (const k of ["FUOBE_PASSWORD", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN", "FUOBE_MODERATION_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS"]) delete process.env[k];
globalThis.__fuobeTestDiskFree = 1e13;

// Nothing but the stand-in services is reached.
const realFetch = globalThis.fetch;
let allowed: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (allowed.some((a) => url.startsWith(a))) return realFetch(input, init);
  return new Response("not reachable in this test", { status: 599 });
}) as typeof fetch;

const auth = await import("@/server/auth");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const { setSetting } = await import("@/server/settings");
const pool = await import("@/server/computer/pool");
const { catalogVersion } = await import("@/server/computer/catalog-version");
const billing = await import("@/server/billing");
const holds = await import("@/server/pool-holds");
const { loadManifest } = await import("@/server/providers/comfyui");
const { loadIndex } = await import("@/server/gpu/index-file");
const { allLanes } = await import("@/lib/lanes");
const v1 = await import("@/lib/link-v1");
const routes = {
  runs: await import("@/app/api/v1/runs/route"),
  run: await import("@/app/api/v1/runs/[id]/route"),
  cancel: await import("@/app/api/v1/runs/[id]/cancel/route"),
  events: await import("@/app/api/v1/runs/[id]/events/route"),
  account: await import("@/app/api/v1/account/route"),
  catalog: await import("@/app/api/v1/catalog/route"),
  generations: await import("@/app/api/generations/route"),
};

type Run = import("@/lib/link-v1").V1Run;
type Refusal = { error: string; code: string; label?: string; needs?: unknown };
const json = async <T,>(r: Response) => (await r.json()) as T;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const rid = () => `r-${crypto.randomUUID()}`;
const IMAGE = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" };

let svc: StandInBilling;
let fake: FakeBilling;
let n = 0;

/** A new account with an app linked to it: its token, and its browser's cookie. */
async function person() {
  const a = auth.createAccount(`hosted-app-${++n}@example.com`, "long enough");
  const tokens = await linkApp(a.id);
  return { id: a.id, cookie: `${auth.SESSION_COOKIE}=${auth.createSession(a.id).value}`, token: tokens.accessToken, grant: tokens.grant.id };
}

/** The run as the account's browser sends it. */
const byCookie = (cookie: string, body: Record<string, unknown>) => {
  const text = JSON.stringify(body);
  return routes.generations.POST(new Request(`${SITE}/api/generations`, { method: "POST", headers: { host: "localhost:3000", cookie, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }));
};
/** The run as the account's app sends it. */
const byToken = (token: string, body: Record<string, unknown>) => routes.runs.POST(appRequest("/api/v1/runs", { bearer: token, body }));
const read = async (token: string, id: string) => (await json<{ run: Run }>(await routes.run.GET(appRequest(`/api/v1/runs/${id}`, { bearer: token }), params({ id })))).run;

function standInWorker() {
  const w = pool.addWorker(`stand-in-${++n}`);
  const lanes = allLanes(loadIndex(), sha);
  pool.patchWorker(w.id, { paused: false, hours: { always: true }, allow: Object.fromEntries(lanes.map((l) => [l.lane, { delayMs: 0 }])), claimAfterMs: 0 });
  db()
    .prepare("UPDATE relay_workers SET lanes_json = ?, facts_json = ?, catalog_version = ?, protocol = 3 WHERE id = ?")
    .run(JSON.stringify({ lanes: lanes.map((l) => l.lane), workflows: loadManifest().workflows.map((x) => x.id) }), JSON.stringify({ vramBytes: 96 * 2 ** 30 }), catalogVersion(), w.id);
  db().prepare("UPDATE relay_workers SET seen_at = ?, paused_local = 0 WHERE id = ?").run(Date.now(), w.id);
}

beforeAll(async () => {
  svc = await startStandInBilling();
  fake = await startFakeBilling();
  allowed = [svc.address, fake.url];
  auth.setPassword("install password");
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN"]) delete process.env[k];
  await svc.close();
  await fake.close();
});

/** The stand-in service answers for runs here (every run free unless a test says otherwise). */
function withStandIn() {
  process.env.FUOBE_BILLING_URL = svc.address;
  process.env.FUOBE_BILLING_TOKEN = svc.token;
  billing.resetBillingCache();
}
/** The service that takes a run and holds it: runs wait instead of being refused. */
function withHolds() {
  process.env.FUOBE_BILLING_URL = fake.url;
  process.env.FUOBE_BILLING_TOKEN = "test-billing-token";
  fake.policy = { ...FAKE_POLICY, limits: { ...FAKE_POLICY.limits, activeRuns: 2, waiting: 0, runsPerHour: 0, outputsPerRun: 4, held: 8 }, ttlS: 0 };
  billing.resetBillingCache();
}

beforeEach(async () => {
  resetRates();
  process.env.FUOBE_HOSTED_RUNS = "1";
  delete process.env.FUOBE_HOSTED_FREE;
  if (!svc.up()) await svc.start();
  svc.calls.length = 0;
  svc.priced = false;
  svc.reserveStatus = null;
  svc.policy = { ...FREE_RUNS_POLICY, ttlS: 0 };
  fake.down = false;
  fake.refuse = null;
  fake.calls.length = 0;
  setSetting("comfyWhere", "workers");
  setSetting("comfyUrl", "");
  setSetting("engineMode", "open");
  setSetting("demoMode", "off");
  db().prepare("DELETE FROM relay_workers").run();
  db().prepare("UPDATE relay_tasks SET state = 'canceled' WHERE state IN ('waiting','sending','queued','running','collecting')").run();
  db().prepare("DELETE FROM pool_holds").run();
  standInWorker();
  withStandIn();
});

const reserves = () => svc.callsOf("/v1/reserve").map((c) => c.body as { requestId: string; account: { id: string }; run: Record<string, unknown>; queue: unknown; shown: unknown });

describe("a linked app's run meets the checks the account's own browser meets", () => {
  it("the service is asked the same things, for the same account", async () => {
    const p = await person();
    const web = await byCookie(p.cookie, { ...IMAGE, requestId: rid() });
    expect(web.status, JSON.stringify(await web.clone().json())).toBe(201);
    const app = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(app.status, JSON.stringify(await app.clone().json())).toBe(201);
    const [first, second] = reserves();
    expect(reserves()).toHaveLength(2);
    expect(second.account).toEqual(first.account);
    expect(second.account.id).toBe(p.id);
    expect(second.run).toEqual(first.run);
    expect(second.shown).toEqual(first.shown);
    expect(second.requestId).not.toBe(first.requestId);
    expect(svc.holdsOf(p.id)).toHaveLength(2);
    // The run waits in line as the account's own: the app reads its place there.
    const run = (await json<{ run: Run }>(app)).run;
    expect(run).toMatchObject({ state: "waiting", progress: null, outputs: [] });
    expect(run.continueUrl).toBeUndefined();
    const placed = await until(async () => {
      await globalThis.__fuobeRunner?.tick();
      globalThis.__fuobeLinkRunViews?.clear();
      const now = await read(p.token, run.id);
      return now.line ? now : null;
    });
    expect(placed!.line).toEqual({ place: expect.any(Number), waitSeconds: expect.toSatisfy((v: unknown) => v === null || typeof v === "number") });
    // Its row says which app asked, and that it runs here.
    const row = db().prepare("SELECT request_json FROM generations WHERE json_extract(request_json, '$.account') = ? ORDER BY rowid DESC LIMIT 1").get(p.id) as { request_json: string };
    expect(JSON.parse(row.request_json)).toMatchObject({ account: p.id, place: "pool", origin: { kind: "app", grant: p.grant } });
  });

  it("one request id is one ask of the service, however often the app sends it", async () => {
    const p = await person();
    const requestId = rid();
    const both = await Promise.all([byToken(p.token, { ...IMAGE, requestId }), byToken(p.token, { ...IMAGE, requestId })]);
    const again = await byToken(p.token, { ...IMAGE, requestId });
    expect([...both, again].map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const ids = await Promise.all([...both, again].map(async (r) => (await json<{ run: Run }>(r)).run.id));
    expect(new Set(ids).size).toBe(1);
    expect(new Set(reserves().map((r) => r.requestId)).size).toBe(1);
    expect(svc.holdsOf(p.id).filter((h) => !h.released)).toHaveLength(1);
    expect((db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(p.id) as { n: number }).n).toBe(1);
  });

  it("what the service keeps off these GPUs is kept off for the app, with the label the pages show", async () => {
    const p = await person();
    svc.policy = { ...FREE_RUNS_POLICY, ttlS: 0, pool: { deny: ["oss-z-image-turbo"] } };
    billing.resetBillingCache();
    const web = await byCookie(p.cookie, { ...IMAGE });
    expect(web.status).toBe(403);
    expect(await web.json()).toMatchObject({ code: "connect-gpu", error: "Self-hosted" });
    const app = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(app.status).toBe(409);
    const refusal = await json<Refusal>(app);
    expect(refusal).toMatchObject({ error: v1.V1_ERRORS["not-here"], code: "not-here", label: "Self-hosted", needs: { kind: "gpu" } });
    expect(Object.keys(refusal).sort()).toEqual(["code", "error", "label", "needs"]);
    globalThis.__fuobeLinkCatalogs?.clear();
    const catalog = await json<import("@/lib/link-v1").V1Catalog>(await routes.catalog.GET(appRequest("/api/v1/catalog", { bearer: p.token })));
    expect(catalog.models.find((m) => m.id === "oss-z-image-turbo")).toMatchObject({ here: false, label: "Self-hosted", needs: { kind: "gpu" } });
    // An account the service keeps off these GPUs altogether gets the same answer both ways.
    svc.policy = { ...FREE_RUNS_POLICY, ttlS: 0, hosted: false };
    billing.resetBillingCache();
    expect((await byCookie(p.cookie, { ...IMAGE })).status).toBe(403);
    const off = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(off.status).toBe(409);
    expect((await json<Refusal>(off)).code).toBe("not-here");
    expect(reserves()).toHaveLength(0);
  });

  it("the app's runs and the browser's count together, and the next one is refused either way", async () => {
    const p = await person();
    // Two at once (the stand-in's rule): one from each.
    expect((await byCookie(p.cookie, { ...IMAGE, requestId: rid() })).status).toBe(201);
    expect((await byToken(p.token, { ...IMAGE, requestId: rid() })).status).toBe(201);
    const web = await byCookie(p.cookie, { ...IMAGE, requestId: rid() });
    expect(web.status).toBe(429);
    const app = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(app.status).toBe(429);
    expect(await app.json()).toEqual({ error: v1.V1_ERRORS["too-many"], code: "too-many" });
    expect(Number(app.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(p.id) as { n: number }).n).toBe(2);
    // And the other way round: two from the app leave no room for the browser's.
    const q = await person();
    expect((await byToken(q.token, { ...IMAGE, requestId: rid() })).status).toBe(201);
    expect((await byToken(q.token, { ...IMAGE, requestId: rid() })).status).toBe(201);
    expect((await byCookie(q.cookie, { ...IMAGE, requestId: rid() })).status).toBe(429);
  });

  it("while the service doesn't answer, neither makes a run, and the app is told to try later in its own words", async () => {
    const p = await person();
    await svc.stop();
    billing.resetBillingCache();
    const web = await byCookie(p.cookie, { ...IMAGE, requestId: rid() });
    const app = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(web.status).toBeGreaterThanOrEqual(400);
    expect([409, 503]).toContain(app.status);
    const body = await json<Refusal>(app);
    expect(["not-here", "try-later"]).toContain(body.code);
    expect(body.error).toBe(v1.V1_ERRORS[body.code as "try-later"]);
    expect(app.headers.get("x-fuobe-billing")).toBeNull();
    expect((db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(p.id) as { n: number }).n).toBe(0);
    await svc.start();
  });

  it("a run the service sets something aside for: asked the same way, and refused the same way when the ask doesn't fit", async () => {
    const p = await person();
    svc.priced = true;
    billing.resetBillingCache();
    const shown = { amount: svc.price, priceVersion: "p1" };
    const web = await byCookie(p.cookie, { ...IMAGE, shown, requestId: rid() });
    const app = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    expect(web.status).toBe(201);
    expect(app.status).toBe(201);
    expect(svc.holdsOf(p.id).map((h) => h.amount)).toEqual([svc.price, svc.price]);
    const [first, second] = reserves();
    expect(second.shown).toEqual(first.shown);
    // Without what the service expects, the browser's run is refused by it, and so is the app's.
    const q = await person();
    const bare = await byCookie(q.cookie, { ...IMAGE, requestId: rid() });
    expect(bare.status).toBe(409);
    const refused = await byToken(q.token, { ...IMAGE, requestId: rid() });
    expect(refused.status).toBe(503);
    // The service's words stay on this Fuobe's own pages: the app gets the one shape, in the API's own words.
    expect(await refused.json()).toEqual({ error: v1.V1_ERRORS["try-later"], code: "try-later" });
    expect(svc.holdsOf(q.id)).toHaveLength(0);
    // The account's page is an address, and nothing the service says of the account goes with it.
    const account = await json<Record<string, unknown>>(await routes.account.GET(appRequest("/api/v1/account", { bearer: p.token })));
    expect(Object.keys(account).sort()).toEqual(["accountUrl", "name"]);
    expect(account.accountUrl).toBe(`${SITE}/settings#account`);
  });
});

describe("a run that is taken and held", () => {
  const RUN_KEYS = ["createdAt", "id", "outputs", "progress", "requestId", "state"];
  const held = (id: string) => {
    const ids = JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
    return holds.holdOf(ids[0]);
  };

  beforeEach(() => withHolds());

  it("held for a step in a browser: the run carries the address to open, and nothing else about the step", async () => {
    const p = await person();
    fake.refuse = { code: "blocked", text: "One more step, then your run starts by itself.", hold: true, title: "One more step", tone: "info", action: { label: "Details", url: "/details?from=app" }, waitFor: { url: "/ready", everyMs: 4000 } };
    const r = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
    const body = await json<{ run: Run }>(r);
    expect(Object.keys(body)).toEqual(["run"]);
    expect(held(body.run.id)?.ready_json).toBeTruthy();
    expect(body.run).toMatchObject({ state: "waiting", progress: null, outputs: [], continueUrl: `${SITE}/details?from=app` });
    expect(Object.keys(body.run).sort()).toEqual([...RUN_KEYS, "continueUrl"].sort());
    expect(JSON.stringify(body)).not.toMatch(/One more step|Details|blocked|service|ready/);
    expect(await read(p.token, body.run.id)).toEqual(body.run);
    // An address on another site is passed on as it is.
    fake.refuse = { ...fake.refuse, action: { label: "Details", url: "https://pay.example.com/step?x=1" } };
    const other = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, requestId: rid() }))).run;
    expect(other.continueUrl).toBe("https://pay.example.com/step?x=1");
    // The stream says the same, and says it again only when the run changes.
    const events = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token }), params({ id: other.id })), { until: () => true });
    expect((events.events[0].data as { run: Run }).run).toEqual(other);
    const quiet = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token, headers: { "last-event-id": events.events[0].id! } }), params({ id: other.id })), { maxMs: 2500 });
    expect(quiet).toEqual({ events: [], ended: false });
    // Stopped by the app: the address goes, and the stream of a run that has ended says so once and ends.
    const stopped = (await json<{ run: Run }>(await routes.cancel.POST(appRequest(`/api/v1/runs/${other.id}/cancel`, { bearer: p.token, method: "POST" }), params({ id: other.id })))).run;
    expect(stopped.state).toBe("stopped");
    expect(stopped.continueUrl).toBeUndefined();
    const end = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token, headers: { "last-event-id": events.events[0].id! } }), params({ id: other.id })), { maxMs: 5000 });
    expect(end.ended).toBe(true);
    expect(end.events.map((e) => (e.data as { run: Run }).run.state)).toEqual(["stopped"]);
  });

  it("held with no address to offer: the run waits, and says nothing more", async () => {
    const p = await person();
    fake.refuse = { code: "blocked", text: "One more step, then your run starts by itself.", hold: true, title: "One more step" };
    const run = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, requestId: rid() }))).run;
    expect(held(run.id)?.ready_json).toBeTruthy();
    expect(run.state).toBe("waiting");
    expect(Object.keys(run).sort()).toEqual(RUN_KEYS);
    // An address that is no page to open is never passed on.
    fake.refuse = { ...fake.refuse, action: { label: "Details", url: "javascript:alert(1)" } };
    const odd = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, requestId: rid() }))).run;
    expect(Object.keys(odd).sort()).toEqual(RUN_KEYS);
  });

  it("held behind the account's own runs: it waits with no address, then takes its place in line", async () => {
    const p = await person();
    const shown = { amount: fake.price.amount, priceVersion: fake.price.version };
    const first = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }))).run;
    await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    const third = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }))).run;
    expect(held(first.id)).toBeUndefined();
    expect(held(third.id)).toBeTruthy();
    expect(third.state).toBe("waiting");
    expect(Object.keys(third).sort()).toEqual(RUN_KEYS);
    // One of its runs ends: the held one enters the line by itself.
    await routes.cancel.POST(appRequest(`/api/v1/runs/${first.id}/cancel`, { bearer: p.token, method: "POST" }), params({ id: first.id }));
    const inLine = await until(async () => {
      await globalThis.__fuobeRunner?.tick();
      globalThis.__fuobeLinkRunViews?.clear();
      const now = await read(p.token, third.id);
      return now.line ? now : null;
    });
    expect(inLine).toMatchObject({ state: "waiting", line: { place: expect.any(Number) } });
  });

  it("a run the service refuses is refused in the API's own words, with nothing of the service's", async () => {
    const p = await person();
    const calls: AppCall[] = [];
    for (const code of ["top-up", "limit", "busy", "closed"]) {
      fake.refuse = { code, text: `The service's own words for ${code}.`, action: { label: "Open", url: "/somewhere" } };
      const r = await byToken(p.token, { ...IMAGE, requestId: rid() });
      expect(r.status, code).toBe(503);
      expect(await r.json(), code).toEqual({ error: v1.V1_ERRORS["try-later"], code: "try-later" });
      expect(r.headers.get("x-fuobe-billing"), code).toBeNull();
      expect(r.headers.get("retry-after"), code).toBeNull();
      calls.push({});
    }
    fake.refuse = { code: "blocked", text: "The service's own words." };
    const blocked = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: v1.V1_ERRORS.declined, code: "declined" });
    expect(calls).toHaveLength(4);
    expect((db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(p.id) as { n: number }).n).toBe(0);
  });
});
