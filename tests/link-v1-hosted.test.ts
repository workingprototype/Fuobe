import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_POLICY, startFakeBilling, type FakeBilling } from "./helpers/fake-billing";
import { appRequest, linkApp, params, readEvents, SITE, until } from "./helpers/link-v1";
import { FREE_RUNS_POLICY, startStandInBilling, type StandInBilling } from "./helpers/standin-billing";
import { tempDir } from "./helpers/temp-dir";

/**
 * A linked app's run on this install's GPUs (hosted runs, with a billing service set): it is the account's own run, so
 * it meets every check the same run meets from the account's browser, and the service is asked the same things for the
 * same account. What the service says for the person (the lines beside Run, the account menu's lines, the card when a
 * run isn't started as asked) reaches the app as this Fuobe's own pages show it, in the service's own words. The
 * service here is a stand-in, and the GPUs are a stand-in worker that takes no job.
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
const { POOL_WORDS } = await import("@/lib/relay");
const { getGeneration } = await import("@/server/generations");
const routes = {
  runs: await import("@/app/api/v1/runs/route"),
  before: await import("@/app/api/v1/runs/check/route"),
  balance: await import("@/app/api/v1/balance/route"),
  button: await import("@/app/api/v1/button/route"),
  run: await import("@/app/api/v1/runs/[id]/route"),
  cancel: await import("@/app/api/v1/runs/[id]/cancel/route"),
  events: await import("@/app/api/v1/runs/[id]/events/route"),
  account: await import("@/app/api/v1/account/route"),
  catalog: await import("@/app/api/v1/catalog/route"),
  generations: await import("@/app/api/generations/route"),
};

type Run = import("@/lib/link-v1").V1Run;
type Card = import("@/lib/link-lines").V1Card;
type Check = import("@/lib/link-lines").V1Check;
type Refusal = { error: string; code: string; label?: string; needs?: unknown; card?: Card; accountUrl?: string };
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

const asSite = (cookie: string, path: string, body: Record<string, unknown>) => {
  const text = JSON.stringify(body);
  return routes.generations.POST(new Request(`${SITE}${path}`, { method: "POST", headers: { host: "localhost:3000", cookie, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }));
};
/** The run as the account's browser sends it, and its check before Run. */
const byCookie = (cookie: string, body: Record<string, unknown>) => asSite(cookie, "/api/generations", body);
const previewByCookie = (cookie: string, body: Record<string, unknown>) => asSite(cookie, "/api/generations?preview=1", body);
/** The run as the account's app sends it, and its check before Run. */
const byToken = (token: string, body: Record<string, unknown>) => routes.runs.POST(appRequest("/api/v1/runs", { bearer: token, body }));
const checkByToken = (token: string, body: Record<string, unknown> = IMAGE) => routes.before.POST(appRequest("/api/v1/runs/check", { bearer: token, body }));
const checked = async (token: string) => json<Check>(await checkByToken(token));
const read = async (token: string, id: string) => (await json<{ run: Run }>(await routes.run.GET(appRequest(`/api/v1/runs/${id}`, { bearer: token }), params({ id })))).run;
const rowsOf = (accountId: string) => (db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(accountId) as { n: number }).n;
const waitingOf = (accountId: string) => (db().prepare("SELECT COUNT(*) AS n FROM pool_holds WHERE account_id = ?").get(accountId) as { n: number }).n;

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
/** The service whose words the tests read ("7 units"), with its usual rules. */
function withFake() {
  process.env.FUOBE_BILLING_URL = fake.url;
  process.env.FUOBE_BILLING_TOKEN = "test-billing-token";
  fake.policy = { ...FAKE_POLICY, ttlS: 0 };
  billing.resetBillingCache();
}
/** The service that takes a run and holds it: runs wait instead of being refused. */
function withHolds() {
  withFake();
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
  fake.quoteAnswer = null;
  fake.overShown = false;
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

/** The price a value to send back says (it also names the app, the run and a time, signed: never read by an app). */
const priceOf = (shown: unknown) => {
  const s = shown as { amount: number; priceVersion: string };
  return { amount: s.amount, priceVersion: s.priceVersion };
};
/** An answer with its card's value as the price it says: two answers a moment apart give the same price, made anew. */
const plain = <T,>(answer: T): T => {
  const a = answer as { card?: { shown?: unknown } };
  return (a.card?.shown ? { ...a, card: { ...a.card, shown: priceOf(a.card.shown) } } : a) as T;
};
/** A value to send back, as this Fuobe makes it: the price, the time it stands until, and its signature. */
const SHOWN_KEYS = ["amount", "priceVersion", "sign", "until"];

describe("a linked app's run meets the checks the account's own browser meets", () => {
  it("the service is asked the same things, for the same account", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
    const web = await byCookie(p.cookie, { ...IMAGE, shown, requestId: rid() });
    expect(web.status, JSON.stringify(await web.clone().json())).toBe(201);
    const app = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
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
    expect(run).toMatchObject({ state: "waiting", outputs: [] });
    expect("progress" in run).toBe(false);
    expect(run.continueUrl).toBeUndefined();
    expect(run.card).toBeUndefined();
    const placed = await until(async () => {
      await globalThis.__fuobeRunner?.tick();
      globalThis.__fuobeLinkRunViews?.clear();
      const now = await read(p.token, run.id);
      return now.line ? now : null;
    });
    expect(placed!.line!.place).toEqual(expect.any(Number));
    // (A wait that isn't known is left out, never null.)
    if ("waitSeconds" in placed!.line!) expect(placed!.line!.waitSeconds).toEqual(expect.any(Number));
    // Its row says which app asked, and that it runs here.
    const row = db().prepare("SELECT request_json FROM generations WHERE json_extract(request_json, '$.account') = ? ORDER BY rowid DESC LIMIT 1").get(p.id) as { request_json: string };
    expect(JSON.parse(row.request_json)).toMatchObject({ account: p.id, place: "pool", origin: { kind: "app", grant: p.grant } });
  });

  it("one request id is one ask of the service, however often the app sends it", async () => {
    const p = await person();
    const requestId = rid();
    const { shown } = await checked(p.token);
    const both = await Promise.all([byToken(p.token, { ...IMAGE, shown, requestId }), byToken(p.token, { ...IMAGE, shown, requestId })]);
    const again = await byToken(p.token, { ...IMAGE, shown, requestId });
    expect([...both, again].map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const ids = await Promise.all([...both, again].map(async (r) => (await json<{ run: Run }>(r)).run.id));
    expect(new Set(ids).size).toBe(1);
    expect(new Set(reserves().map((r) => r.requestId)).size).toBe(1);
    expect(svc.holdsOf(p.id).filter((h) => !h.released)).toHaveLength(1);
    expect(rowsOf(p.id)).toBe(1);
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
    // The check before Run says the same: Run is off, with the label and what the run runs on.
    const before = await checked(p.token);
    expect(before).toMatchObject({ run: false, lines: [{ text: "Self-hosted" }], needs: { kind: "gpu" } });
    expect(Object.keys(before).sort()).toEqual(["lines", "needs", "run"]);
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
    const { shown } = await checked(p.token);
    expect((await byCookie(p.cookie, { ...IMAGE, shown, requestId: rid() })).status).toBe(201);
    expect((await byToken(p.token, { ...IMAGE, shown, requestId: rid() })).status).toBe(201);
    const web = await byCookie(p.cookie, { ...IMAGE, shown, requestId: rid() });
    expect(web.status).toBe(429);
    const app = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    expect(app.status).toBe(429);
    expect(await app.json()).toEqual({ error: v1.V1_ERRORS["too-many"], code: "too-many" });
    expect(Number(app.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(rowsOf(p.id)).toBe(2);
    // And the other way round: two from the app leave no room for the browser's.
    const q = await person();
    const { shown: own } = await checked(q.token);
    expect((await byToken(q.token, { ...IMAGE, shown: own, requestId: rid() })).status).toBe(201);
    expect((await byToken(q.token, { ...IMAGE, shown: own, requestId: rid() })).status).toBe(201);
    expect((await byCookie(q.cookie, { ...IMAGE, shown: own, requestId: rid() })).status).toBe(429);
  });

  it("while the service doesn't answer, neither makes a run, and the app is told to try later, with when", async () => {
    const p = await person();
    await svc.stop();
    billing.resetBillingCache();
    const web = await byCookie(p.cookie, { ...IMAGE, requestId: rid() });
    const app = await byToken(p.token, { ...IMAGE, requestId: rid() });
    expect(web.status).toBeGreaterThanOrEqual(400);
    expect(app.status).toBe(503);
    const body = await json<Refusal>(app);
    expect(body.code).toBe("try-later");
    expect(body.error).toBe(v1.V1_ERRORS["try-later"]);
    expect(Number(app.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(app.headers.get("x-fuobe-billing")).toBeNull();
    expect(rowsOf(p.id)).toBe(0);
    await svc.start();
  });

  it("a run the service sets something aside for: asked the same way with what the check gave", async () => {
    const p = await person();
    svc.priced = true;
    billing.resetBillingCache();
    // The check before Run gives the lines the page shows, and the value to send back.
    const before = await checked(p.token);
    const page = await json<{ quote: { text: string; amount: number; priceVersion: string } }>(await previewByCookie(p.cookie, { ...IMAGE }));
    expect(before.run).toBe(true);
    expect(before.lines).toEqual([{ text: page.quote.text }]);
    expect(priceOf(before.shown)).toEqual({ amount: page.quote.amount, priceVersion: page.quote.priceVersion });
    expect(Object.keys(before.shown!).sort()).toEqual(SHOWN_KEYS);
    const web = await byCookie(p.cookie, { ...IMAGE, shown: before.shown, requestId: rid() });
    const app = await byToken(p.token, { ...IMAGE, shown: before.shown, requestId: rid() });
    expect(web.status).toBe(201);
    expect(app.status).toBe(201);
    expect(svc.holdsOf(p.id).map((h) => h.amount)).toEqual([svc.price, svc.price]);
    const [first, second] = reserves();
    expect(second.shown).toEqual(first.shown);
    // The account's page is an address, and nothing the service says of the account goes with it.
    const account = await json<Record<string, unknown>>(await routes.account.GET(appRequest("/api/v1/account", { bearer: p.token })));
    expect(Object.keys(account).sort()).toEqual(["accountUrl", "name"]);
    expect(account.accountUrl).toBe(`${SITE}/settings#account`);
  });

  it("only a value this Fuobe gave this app for this run stands: made up, changed, too old, another run's, another app's or another account's, it is none, and the run is answered with the price now and never charged", async () => {
    const server = await import("@/server/link-v1");
    const p = await person();
    svc.priced = true;
    svc.price = 3;
    billing.resetBillingCache();
    const before = await checked(p.token);
    expect(priceOf(before.shown)).toEqual({ amount: 3, priceVersion: expect.any(String) });
    // The price goes up after the check.
    svc.price = 40;
    billing.resetBillingCache();
    const second = await linkApp(p.id, { installId: "install-second" });
    const other = await person();
    const stale = { ...before.shown!, until: Date.now() - 1 };
    const wrongs: [string, string, Record<string, unknown>][] = [
      ["made up, far above any price", p.token, { ...IMAGE, shown: { amount: 1_000_000_000, priceVersion: "anything" } }],
      ["made up, with this Fuobe's own price version", p.token, { ...IMAGE, shown: { amount: 1_000_000_000, priceVersion: priceOf(before.shown).priceVersion } }],
      ["its amount changed", p.token, { ...IMAGE, shown: { ...before.shown!, amount: 1_000_000_000 } }],
      ["its signature changed", p.token, { ...IMAGE, shown: { ...before.shown!, sign: `${String(before.shown!.sign).slice(0, -2)}AA` } }],
      ["its time moved on", p.token, { ...IMAGE, shown: { ...before.shown!, until: Number(before.shown!.until) + 60_000 } }],
      ["past its time", p.token, { ...IMAGE, shown: stale }],
      ["for another run", p.token, { ...IMAGE, prompt: "another run altogether", shown: before.shown }],
      ["sent by another app of the account", second.accessToken, { ...IMAGE, shown: before.shown }],
      ["sent by another account's app", other.token, { ...IMAGE, shown: before.shown }],
    ];
    for (const [why, token, body] of wrongs) {
      const r = await byToken(token, { ...body, requestId: rid() });
      expect(r.status, why).toBe(409);
      const answer = await json<Refusal>(r);
      // The card has the price now, to show, and a value of its own to send back with the run.
      expect(answer.code, why).toBe("action-needed");
      expect(answer.card?.lines, why).toEqual([{ text: "40 units" }]);
      expect(priceOf(answer.card?.shown), why).toEqual({ amount: 40, priceVersion: expect.any(String) });
    }
    // Nothing was made, and the service was never asked to set anything aside.
    expect(reserves()).toHaveLength(0);
    expect(rowsOf(p.id) + rowsOf(other.id)).toBe(0);
    expect(svc.holdsOf(p.id)).toHaveLength(0);
    // A value made a moment past its time, as signShown makes it: none.
    const viewer = { account: auth.accountById(p.id)!, grant: { id: p.grant } } as never;
    const old = server.signShown(viewer, { ...IMAGE }, { amount: 3, priceVersion: "v" }, Date.now() - server.SHOWN_MS - 1);
    expect(server.shownFor(viewer, { ...IMAGE, shown: old })).toBeNull();
    expect(server.shownFor(viewer, { ...IMAGE, shown: server.signShown(viewer, { ...IMAGE }, { amount: 3, priceVersion: "v" }) })).toEqual({ amount: 3, priceVersion: "v" });
    // The same body written in another order, with its own request id: the same run, so the value stands.
    expect(server.shownFor(viewer, { requestId: "x".repeat(10), prompt: IMAGE.prompt, modelId: IMAGE.modelId, feature: IMAGE.feature, shown: server.signShown(viewer, { ...IMAGE }, { amount: 3, priceVersion: "v" }) })).toEqual({ amount: 3, priceVersion: "v" });
    expect(server.SHOWN_MS).toBe(10 * 60_000);
    // The value the check gave stands for its own run: the price went up since, so the service says so, and nothing is
    // set aside; the card's value then runs it at the price the app shows.
    const honest = await byToken(p.token, { ...IMAGE, shown: before.shown, requestId: rid() });
    expect(honest.status).toBe(409);
    const changed = await json<Refusal>(honest);
    expect(reserves().map((r) => r.shown)).toEqual([priceOf(before.shown)]);
    expect(svc.holdsOf(p.id)).toHaveLength(0);
    const ran = await byToken(p.token, { ...IMAGE, shown: changed.card!.shown, requestId: rid() });
    expect(ran.status, JSON.stringify(await ran.clone().json())).toBe(201);
    expect(reserves().at(-1)!.shown).toEqual(priceOf(changed.card!.shown));
    expect(svc.holdsOf(p.id).map((h) => h.amount)).toEqual([40]);
  });

  it("the direct path: a run that would start at once, sent with nothing from the check, makes and sets aside nothing, whatever the service's amount, and answers the card with the lines and the value", async () => {
    // Once with the stand-in's amount at nothing, once above it.
    for (const priced of [false, true]) {
      const q = await person();
      svc.priced = priced;
      billing.resetBillingCache();
      svc.calls.length = 0;
      const requestId = rid();
      const refused = await byToken(q.token, { ...IMAGE, requestId });
      expect(refused.status, String(priced)).toBe(409);
      expect(refused.headers.get("x-fuobe-billing")).toBeNull();
      const body = await json<Refusal>(refused);
      // The card is this Fuobe's own: the lines its check before Run shows now, and the value that check gives.
      const before = await checked(q.token);
      expect(before.run).toBe(true);
      expect(before.shown).toBeTruthy();
      expect(plain(body), String(priced)).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { lines: before.lines, shown: priceOf(before.shown) } });
      expect(Object.keys(body.card!.shown!).sort()).toEqual(SHOWN_KEYS);
      // The service was asked what the run is, never to set anything aside; nothing was made.
      expect(reserves(), String(priced)).toHaveLength(0);
      expect(svc.holdsOf(q.id)).toHaveLength(0);
      expect(rowsOf(q.id)).toBe(0);
      expect(waitingOf(q.id)).toBe(0);
      // Sent again as it was, with that value: the run is made, under the same id.
      const again = await byToken(q.token, { ...IMAGE, requestId, shown: body.card!.shown });
      expect(again.status, JSON.stringify(await again.clone().json())).toBe(201);
      expect(reserves().map((r) => r.shown)).toEqual([priceOf(body.card!.shown)]);
      expect(svc.holdsOf(q.id)).toHaveLength(1);
      expect(rowsOf(q.id)).toBe(1);
    }
  });
});

describe("what the service says for the person, as this Fuobe's own pages show it", () => {
  beforeEach(() => withFake());

  it("the check before Run: the page's lines, the place in line, and the value to send back, each for its own account", async () => {
    const p = await person();
    const q = await person();
    const r = await checkByToken(p.token);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const before = await json<Check>(r);
    const page = await json<{ quote: Record<string, unknown>; line: { place: number } }>(await previewByCookie(p.cookie, { ...IMAGE }));
    expect(before).toEqual({ run: true, lines: [{ text: page.quote.text, sub: page.quote.sub }], line: { place: page.line.place, waitSeconds: expect.any(Number) }, shown: expect.objectContaining({ amount: page.quote.amount, priceVersion: page.quote.priceVersion }) });
    expect(Object.keys(before.shown!).sort()).toEqual(SHOWN_KEYS);
    // Asked of the service as the account, by the one function the page uses: another account's check asks for itself.
    await checked(q.token);
    const asked = fake.calls_of("/v1/quote").map((c) => (c.body as { account: { id: string } }).account.id);
    expect(new Set(asked)).toEqual(new Set([p.id, q.id]));
    // A run the service says no to before Run: Run is off, with its words, its link and its button.
    fake.quoteAnswer = { allowed: false, code: "limit", text: "Words for now.", sub: "A smaller line.", action: { label: "Open", url: "/account/somewhere" }, offer: { key: "more.please", label: "Tell me", text: "A line with the button." } };
    billing.resetBillingCache();
    const off = await checked(q.token);
    expect(off).toEqual({
      run: false,
      lines: [{ text: "Words for now.", sub: "A smaller line." }],
      link: { label: "Open", url: `${SITE}/account/somewhere` },
      button: { key: "more.please", label: "Tell me", text: "A line with the button." },
    });
    // A press of that button is passed on as the page's press is, for this account.
    const pressed = await routes.button.POST(appRequest("/api/v1/button", { bearer: q.token, body: { key: "more.please" } }));
    expect(pressed.status).toBe(200);
    expect(await pressed.json()).toEqual({ text: "Thanks, noted." });
    expect(fake.calls_of("/v1/interest").at(-1)!.body).toEqual({ account: q.id, key: "more.please" });
    // The service doesn't answer the press: the app is told to try again, and when; the button isn't said to be gone.
    fake.down = "error";
    const later = await routes.button.POST(appRequest("/api/v1/button", { bearer: q.token, body: { key: "more.please" } }));
    fake.down = false;
    expect(later.status).toBe(503);
    expect(await later.json()).toEqual({ error: v1.V1_ERRORS["try-later"], code: "try-later" });
    expect(Number(later.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(rowsOf(p.id) + rowsOf(q.id)).toBe(0);
    expect(fake.calls_of("/v1/reserve")).toHaveLength(0);
  });

  it("the account menu's lines, each account its own", async () => {
    const p = await person();
    const q = await person();
    const r = await routes.balance.GET(appRequest("/api/v1/balance", { bearer: p.token }));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ chip: "70 units", text: "70 units left", lines: [{ label: "Today", text: "70 units" }] });
    await routes.balance.GET(appRequest("/api/v1/balance?zone=Asia/Kolkata", { bearer: q.token }));
    const asked = fake.calls_of("/v1/balance").map((c) => new URLSearchParams(c.path.split("?")[1] ?? "").get("account"));
    expect(asked).toEqual([p.id, q.id]);
    // While the service doesn't answer there is nothing to show, in the same shape.
    fake.down = "error";
    billing.resetBillingCache();
    const o = await person();
    expect(await (await routes.balance.GET(appRequest("/api/v1/balance", { bearer: o.token }))).json()).toEqual({ lines: [] });
    fake.down = false;
  });

  it("the account's page is asked for seldom, and never stands in for the menu's lines on the reader's clock", async () => {
    const p = await person();
    billing.resetBillingCache();
    globalThis.__fuobeLinkAccountPages?.clear();
    const zones = () => fake.calls_of("/v1/balance").map((c) => new URLSearchParams(c.path.split("?")[1] ?? "")).filter((q) => q.get("account") === p.id).map((q) => q.get("tz"));
    const account = () => routes.account.GET(appRequest("/api/v1/account", { bearer: p.token }));
    // The app reads who it is, again and again: the address is asked for once.
    for (let i = 0; i < 5; i++) expect((await account()).status).toBe(200);
    expect(zones()).toEqual([null]);
    // Then the menu's lines for a reader in a zone, at once: asked for with that zone, not answered from the read above.
    expect((await routes.balance.GET(appRequest("/api/v1/balance?zone=Asia/Kolkata", { bearer: p.token }))).status).toBe(200);
    expect(zones()).toEqual([null, "Asia/Kolkata"]);
    // Lines this Fuobe keeps for the account's own browser are left as they are, and answer the address with no ask.
    const keptForBrowser = globalThis.__fuobeBillingBalances!.get(p.id);
    globalThis.__fuobeLinkAccountPages?.clear();
    expect((await account()).status).toBe(200);
    expect(zones()).toEqual([null, "Asia/Kolkata"]);
    expect(globalThis.__fuobeBillingBalances!.get(p.id)).toBe(keptForBrowser);
    // A refusal that names the account's page asks for nothing either.
    fake.refuse = { code: "limit", text: "The service's own words." };
    const { shown } = await checked(p.token);
    const refused = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    fake.refuse = null;
    expect((await json<Refusal>(refused)).accountUrl).toBe(`${SITE}/settings#account`);
    expect(zones()).toEqual([null, "Asia/Kolkata"]);
  });

  it("a run the service refuses: the card its page opens, in the service's words, with full addresses", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
    for (const code of ["top-up", "limit", "closed", "blocked"]) {
      fake.refuse = { code, text: `The service's own words for ${code}.`, title: "A title", tone: "info", action: { label: "Open", url: "/somewhere" }, offer: { key: "more.please", label: "Tell me" } };
      const r = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
      expect(r.status, code).toBe(409);
      expect(await r.json(), code).toEqual({
        error: v1.V1_ERRORS["action-needed"],
        code: "action-needed",
        card: { title: "A title", text: `The service's own words for ${code}.`, tone: "info", link: { label: "Open", url: `${SITE}/somewhere` }, button: { key: "more.please", label: "Tell me" } },
      });
      expect(r.headers.get("x-fuobe-billing"), code).toBeNull();
      expect(r.headers.get("retry-after"), code).toBeNull();
    }
    // With no link or button of its own, the account's page is where the person goes.
    fake.refuse = { code: "top-up", text: "The service's own words." };
    const plain = await json<Refusal>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }));
    expect(plain).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { text: "The service's own words." }, accountUrl: `${SITE}/settings#account` });
    // An address that is no page to open is dropped; one on another site stays as it is.
    fake.refuse = { code: "top-up", text: "Words.", action: { label: "Open", url: "javascript:alert(1)" }, links: [{ label: "One", url: "https://pay.example.com/a?b=1" }, { label: "Two", url: "//elsewhere.example.com/x" }, { label: "Three", url: "http://plain.example.com/" }] };
    const odd = await json<Refusal>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }));
    expect(odd.card).toEqual({ text: "Words.", links: [{ label: "One", url: "https://pay.example.com/a?b=1" }] });
    // A state that passes by itself: try later, with when, and the card.
    fake.refuse = { code: "busy", text: "The service's own words for busy." };
    const busy = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    expect(busy.status).toBe(503);
    expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await busy.json()).toEqual({ error: v1.V1_ERRORS["try-later"], code: "try-later", card: { text: "The service's own words for busy." } });
    expect(rowsOf(p.id)).toBe(0);
  });

  it("a price that changed since the check: the card has the new lines and the new value, and the run goes with them", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
    const was = { ...fake.price };
    try {
      fake.price = { amount: was.amount + 1, version: "v-next" };
      billing.resetBillingCache();
      const requestId = rid();
      const r = await byToken(p.token, { ...IMAGE, shown, requestId });
      expect(r.status).toBe(409);
      const body = await json<Refusal>(r);
      expect(body.code).toBe("action-needed");
      expect(body.accountUrl).toBeUndefined();
      expect(plain(body).card).toEqual({ text: `The price is now ${fake.price.amount} units.`, lines: [{ text: `${fake.price.amount} units`, sub: "from your test balance" }], shown: { amount: fake.price.amount, priceVersion: "v-next" } });
      expect(rowsOf(p.id)).toBe(0);
      expect((await byToken(p.token, { ...IMAGE, shown: body.card!.shown, requestId })).status).toBe(201);
    } finally {
      fake.price = was;
    }
  });
});

describe("a run that is taken and held", () => {
  const RUN_KEYS = ["createdAt", "id", "outputs", "requestId", "state"];
  const STEP = { title: "One more step", text: "One more step, then your run starts by itself." };
  const held = (id: string) => {
    const ids = JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
    return holds.holdOf(ids[0]);
  };

  beforeEach(() => withHolds());

  it("held for a step in a browser: the run carries the card its page opens and the address to open", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
    fake.refuse = { code: "blocked", ...STEP, hold: true, tone: "info", action: { label: "Details", url: "/details?from=app" }, waitFor: { url: "/ready-yet", everyMs: 4000 } };
    const r = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
    const body = await json<{ run: Run }>(r);
    expect(Object.keys(body)).toEqual(["run"]);
    expect(held(body.run.id)?.ready_json).toBeTruthy();
    expect(body.run).toMatchObject({ state: "waiting", outputs: [], continueUrl: `${SITE}/details?from=app`, card: { ...STEP, tone: "info", link: { label: "Details", url: `${SITE}/details?from=app` } } });
    expect(Object.keys(body.run).sort()).toEqual([...RUN_KEYS, "card", "continueUrl"].sort());
    expect(Object.keys(body.run.card!).sort()).toEqual(["link", "text", "title", "tone"]);
    // The part only this Fuobe's own page can use stays there.
    expect(JSON.stringify(body)).not.toMatch(/ready-yet|waitFor|everyMs|blocked/);
    expect(await read(p.token, body.run.id)).toEqual(body.run);
    // An address on another site is passed on as it is.
    fake.refuse = { ...fake.refuse, action: { label: "Details", url: "https://pay.example.com/step?x=1" } };
    const other = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }))).run;
    expect(other.continueUrl).toBe("https://pay.example.com/step?x=1");
    expect(other.card!.link).toEqual({ label: "Details", url: "https://pay.example.com/step?x=1" });
    // The stream says the same, and says it again only when the run changes.
    const events = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token }), params({ id: other.id })), { until: () => true });
    expect((events.events[0].data as { run: Run }).run).toEqual(other);
    const quiet = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token, headers: { "last-event-id": events.events[0].id! } }), params({ id: other.id })), { maxMs: 2500 });
    expect(quiet).toEqual({ events: [], ended: false });
    // Stopped by the app: the card and the address go, and the stream of a run that has ended says so once and ends.
    const stopped = (await json<{ run: Run }>(await routes.cancel.POST(appRequest(`/api/v1/runs/${other.id}/cancel`, { bearer: p.token, method: "POST" }), params({ id: other.id })))).run;
    expect(stopped.state).toBe("stopped");
    expect(stopped.continueUrl).toBeUndefined();
    expect(stopped.card).toBeUndefined();
    const end = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${other.id}/events`, { bearer: p.token, headers: { "last-event-id": events.events[0].id! } }), params({ id: other.id })), { maxMs: 5000 });
    expect(end.ended).toBe(true);
    expect(end.events.map((e) => (e.data as { run: Run }).run.state)).toEqual(["stopped"]);
  });

  it("held with no address to offer: the run waits with the card's words", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
    fake.refuse = { code: "blocked", ...STEP, hold: true };
    const run = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }))).run;
    expect(held(run.id)?.ready_json).toBeTruthy();
    expect(run.state).toBe("waiting");
    expect(Object.keys(run).sort()).toEqual([...RUN_KEYS, "card"].sort());
    expect(run.card).toEqual(STEP);
    // An address that is no page to open is never passed on.
    fake.refuse = { ...fake.refuse, action: { label: "Details", url: "javascript:alert(1)" } };
    const odd = (await json<{ run: Run }>(await byToken(p.token, { ...IMAGE, shown, requestId: rid() }))).run;
    expect(Object.keys(odd).sort()).toEqual([...RUN_KEYS, "card"].sort());
    expect(odd.card).toEqual(STEP);
  });

  it("held behind the account's own runs: it waits with nothing more to show, then takes its place in line", async () => {
    const p = await person();
    const { shown } = await checked(p.token);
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

  it("the held path: a run the service would hold, sent with nothing from the check, isn't taken and nothing waits, whatever the service's amount; the answer is the direct path's; sent again with the card's value, it waits and then starts by itself", async () => {
    const usual = { ...fake.price };
    const HOLD = { code: "blocked", ...STEP, hold: true, tone: "info", action: { label: "Details", url: "/details" }, waitFor: { url: "/ready-yet", everyMs: 4000 } };
    try {
      // Once at the service's amount of nothing: the two paths answer alike there too.
      fake.price = { amount: 0, version: "v-nothing" };
      billing.resetBillingCache();
      const o = await person();
      const asked = fake.calls_of("/v1/reserve").length;
      const direct = await json<Refusal>(await byToken(o.token, { ...IMAGE, requestId: rid() }));
      fake.refuse = HOLD;
      const heldAnswer = await byToken(o.token, { ...IMAGE, requestId: rid() });
      expect(heldAnswer.status).toBe(409);
      expect(plain(await heldAnswer.json())).toEqual(plain(direct));
      expect(plain(direct)).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { lines: [{ text: "0 units", sub: "from your test balance" }], shown: { amount: 0, priceVersion: "v-nothing" } } });
      expect(fake.calls_of("/v1/reserve")).toHaveLength(asked);
      expect(rowsOf(o.id) + waitingOf(o.id)).toBe(0);
    } finally {
      fake.price = usual;
      fake.refuse = null;
      billing.resetBillingCache();
    }
    const p = await person();
    // The same run where it would start at once: what the direct path answers.
    const direct = await json<Refusal>(await byToken(p.token, { ...IMAGE, requestId: rid() }));
    fake.refuse = HOLD;
    const requestId = rid();
    const setAside = fake.holds.size;
    const asked = fake.calls_of("/v1/reserve").length;
    const bare = await byToken(p.token, { ...IMAGE, requestId });
    expect(bare.status).toBe(409);
    const body = await json<Refusal>(bare);
    expect(plain(body)).toEqual(plain(direct));
    expect(plain(body)).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { lines: [{ text: "7 units", sub: "from your test balance" }], shown: priceOf((await checked(p.token)).shown) } });
    expect(JSON.stringify(body)).not.toMatch(/ready-yet|waitFor/);
    // Nothing was made, nothing waits, and the service was never asked to set anything aside.
    expect(rowsOf(p.id)).toBe(0);
    expect(waitingOf(p.id)).toBe(0);
    expect(fake.holds.size).toBe(setAside);
    expect(fake.calls_of("/v1/reserve")).toHaveLength(asked);
    // The same run again, with the value the card gave: taken and held, with its card.
    const again = await byToken(p.token, { ...IMAGE, requestId, shown: body.card!.shown });
    expect(again.status, JSON.stringify(await again.clone().json())).toBe(201);
    const run = (await json<{ run: Run }>(again)).run;
    expect(run).toMatchObject({ state: "waiting", continueUrl: `${SITE}/details`, card: { ...STEP } });
    expect(held(run.id)?.ready_json).toBeTruthy();
    // The service says ready: the run takes its place in line, with what the person saw set aside for it.
    fake.refuse = null;
    const inLine = await until(async () => {
      await globalThis.__fuobeRunner?.tick();
      globalThis.__fuobeLinkRunViews?.clear();
      const now = await read(p.token, run.id);
      expect(now.state).toBe("waiting");
      return now.line ? now : null;
    }, 800);
    expect(inLine).toBeTruthy();
    expect(inLine!.card).toBeUndefined();
    expect(held(run.id)).toBeUndefined();
    expect([...fake.holds.values()].slice(setAside).map((h) => h.amount)).toEqual([fake.price.amount]);
  });

  it("a value that says nothing is no value: the empty one, one of the wrong kind and one too long are answered as none, on both paths", async () => {
    const p = await person();
    const none = await json<Refusal>(await byToken(p.token, { ...IMAGE, requestId: rid() }));
    expect(priceOf(none.card?.shown)).toEqual({ amount: fake.price.amount, priceVersion: fake.price.version });
    const NOTHING: unknown[] = [
      { amount: 0, priceVersion: "" },
      { amount: String(fake.price.amount), priceVersion: fake.price.version },
      { amount: fake.price.amount },
      { amount: -1, priceVersion: fake.price.version },
      { amount: fake.price.amount, priceVersion: "x".repeat(201) },
      { amount: fake.price.amount, priceVersion: 7 },
      String(fake.price.amount),
      [fake.price.amount, fake.price.version],
      null,
    ];
    const setAside = fake.holds.size;
    for (const path of ["direct", "held"]) {
      fake.refuse = path === "held" ? { code: "blocked", ...STEP, hold: true } : null;
      const asked = fake.calls_of("/v1/reserve").length;
      for (const shown of NOTHING) {
        const r = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
        expect(r.status, `${path} ${JSON.stringify(shown)}`).toBe(409);
        expect(plain(await r.json()), `${path} ${JSON.stringify(shown)}`).toEqual(plain(none));
      }
      expect(fake.calls_of("/v1/reserve"), path).toHaveLength(asked);
      expect(rowsOf(p.id) + waitingOf(p.id), path).toBe(0);
      expect(fake.holds.size, path).toBe(setAside);
    }
    fake.refuse = null;
    // A run the service says no to before Run: its words and its link, and no value to send back (there is none).
    fake.quoteAnswer = { allowed: false, amount: 0, priceVersion: "", code: "limit", text: "Words for now.", sub: "A smaller line.", action: { label: "Open", url: "/account/somewhere" } };
    billing.resetBillingCache();
    const asked = fake.calls_of("/v1/reserve").length;
    for (const shown of [undefined, { amount: 0, priceVersion: "" }]) {
      const no = await byToken(p.token, { ...IMAGE, requestId: rid(), ...(shown && { shown }) });
      expect(no.status).toBe(409);
      expect(await no.json()).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { text: "Words for now.", link: { label: "Open", url: `${SITE}/account/somewhere` } } });
    }
    expect((await checked(p.token)).shown).toBeUndefined();
    expect(fake.calls_of("/v1/reserve")).toHaveLength(asked);
    expect(rowsOf(p.id) + waitingOf(p.id)).toBe(0);
  });

  it("while the service is quiet and nothing is known of the run's price, a run sent with nothing from the check waits for it as the account's own does, and is never charged a price nobody saw; one sent with the check's value waits and then starts", async () => {
    const was = { ...billing.RESERVE_INLINE };
    try {
      billing.RESERVE_INLINE.ms = 200;
      const p = await person();
      const { shown, lines } = await checked(p.token);
      const setAside = fake.holds.size;
      fake.down = "error";
      // The last lines this Fuobe had for the run are what the person is shown, with their value: nothing is taken.
      const bare = await byToken(p.token, { ...IMAGE, requestId: rid() });
      expect(bare.status).toBe(409);
      expect(plain(await bare.json())).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { lines, shown: priceOf(shown) } });
      expect(rowsOf(p.id)).toBe(0);
      expect(waitingOf(p.id)).toBe(0);
      // With no lines known for the run, the run is taken and waits for the service, as one pressed on the account's own
      // page is then (which shows no price either).
      const known = new Map(globalThis.__fuobeBillingQuotes);
      globalThis.__fuobeBillingQuotes!.clear();
      const blind: Run[] = [];
      for (const nothing of [undefined, { amount: 0, priceVersion: "" }]) {
        const r = await byToken(p.token, { ...IMAGE, requestId: rid(), ...(nothing && { shown: nothing }) });
        expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
        blind.push((await json<{ run: Run }>(r)).run);
      }
      for (const run of blind) {
        expect(run.state).toBe("waiting");
        expect(held(run.id)?.reason).toBe("service");
      }
      const web = await byCookie(p.cookie, { ...IMAGE, requestId: rid() });
      expect(web.status, JSON.stringify(await web.clone().json())).toBeLessThan(300);
      expect(waitingOf(p.id)).toBe(3);
      // (This Fuobe's check has no value to give then, and never gives the empty one.)
      expect((await checked(p.token)).shown).toBeUndefined();
      for (const [k, v] of known) globalThis.__fuobeBillingQuotes!.set(k, v);
      expect(fake.holds.size).toBe(setAside);
      // With the value the check gave before, the run is taken and waits for the service, as the account's own does.
      const kept = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
      expect(kept.status, JSON.stringify(await kept.clone().json())).toBe(201);
      const run = (await json<{ run: Run }>(kept)).run;
      expect(run.state).toBe("waiting");
      expect(held(run.id)).toBeTruthy();
      fake.down = false;
      // The service answers: the run with the price shown takes its place in line with that price set aside; the runs
      // sent with none shown end in the service's words, with nothing set aside, as the account's own run does.
      const done = await until(async () => {
        await globalThis.__fuobeRunner?.tick();
        globalThis.__fuobeLinkRunViews?.clear();
        const now = await read(p.token, run.id);
        expect(now.state).toBe("waiting");
        const ended = await Promise.all(blind.map((b) => read(p.token, b.id)));
        return now.line && ended.every((e) => e.state === "did-not-finish") && waitingOf(p.id) === 0 ? ended : null;
      }, 800);
      expect(done).toBeTruthy();
      // The words are the ones the account's own page shows for its run that ended the same way.
      const siteRow = db().prepare("SELECT id FROM generations WHERE json_extract(request_json, '$.account') = ? AND status = 'failed' AND json_extract(request_json, '$.origin') IS NULL").get(p.id) as { id: string };
      const siteError = getGeneration(siteRow.id)?.error;
      expect(siteError).toBeTruthy();
      for (const e of done!) expect(e.error).toBe(siteError);
      expect(rowsOf(p.id) - (db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ? AND status = 'failed'").get(p.id) as { n: number }).n).toBe(1);
      expect([...fake.holds.values()].slice(setAside).map((h) => h.amount)).toEqual([fake.price.amount]);
    } finally {
      Object.assign(billing.RESERVE_INLINE, was);
    }
  });

  it("never charged a price the app didn't show: a service that sets more aside gets its hold back, at once and after a wait; one whose quote is empty shows no price, so the run waits for one", async () => {
    const was = { ...billing.RESERVE_INLINE };
    const usual = { ...fake.price };
    const released = (from: number) => until(() => {
      const made = [...fake.holds.values()].slice(from);
      return made.length && made.every((h) => h.released) ? made : null;
    });
    try {
      billing.RESERVE_INLINE.ms = 200;
      fake.overShown = true;
      // At once: the check said 7, the service sets 9 aside; the hold goes back, and the app is shown 9.
      const p = await person();
      const { shown } = await checked(p.token);
      fake.price = { amount: 9, version: "v9" };
      billing.resetBillingCache();
      const setAside = fake.holds.size;
      const r = await byToken(p.token, { ...IMAGE, shown, requestId: rid() });
      expect(r.status).toBe(409);
      expect(plain(await r.json())).toEqual({ error: v1.V1_ERRORS["action-needed"], code: "action-needed", card: { lines: [{ text: "9 units", sub: "from your test balance" }], shown: { amount: 9, priceVersion: "v9" } } });
      expect(rowsOf(p.id) + waitingOf(p.id)).toBe(0);
      expect((await released(setAside))?.map((h) => h.amount)).toEqual([9]);
      // After a wait: sent with no price known while the service was quiet, the run waits; the service then sets 9
      // aside for it, and that hold goes back as the run ends, not charged.
      const q = await person();
      fake.down = "error";
      globalThis.__fuobeBillingQuotes!.clear();
      const waits = await byToken(q.token, { ...IMAGE, requestId: rid() });
      expect(waits.status).toBe(201);
      const run = (await json<{ run: Run }>(waits)).run;
      const before = fake.holds.size;
      fake.down = false;
      const ended = await until(async () => {
        await globalThis.__fuobeRunner?.tick();
        globalThis.__fuobeLinkRunViews?.clear();
        const now = await read(q.token, run.id);
        return now.state === "did-not-finish" ? now : null;
      }, 800);
      expect(ended?.error).toBe(POOL_WORDS.priceNotShown);
      expect(ended?.error).toMatch(/ Not charged\.$/);
      expect((await released(before))?.map((h) => h.amount)).toEqual([9]);
      expect(waitingOf(q.id)).toBe(0);
      // A service whose quote is the empty one shows no price: a run with none shown isn't taken, and nothing is asked
      // of the service to set aside; the app is told to try later, with when.
      fake.overShown = false;
      fake.quoteAnswer = { allowed: true, amount: 0, priceVersion: "", text: "" };
      billing.resetBillingCache();
      const asked = fake.calls_of("/v1/reserve").length;
      expect((await checked(q.token)).shown).toBeUndefined();
      for (const nothing of [undefined, { amount: 0, priceVersion: "" }]) {
        const e = await byToken(q.token, { ...IMAGE, requestId: rid(), ...(nothing && { shown: nothing }) });
        expect(e.status).toBe(503);
        expect(Number(e.headers.get("retry-after"))).toBeGreaterThan(0);
        expect((await json<Refusal>(e)).code).toBe("try-later");
      }
      expect(fake.calls_of("/v1/reserve")).toHaveLength(asked);
      expect(waitingOf(q.id)).toBe(0);
    } finally {
      Object.assign(billing.RESERVE_INLINE, was);
      fake.price = usual;
      fake.overShown = false;
      fake.quoteAnswer = null;
      fake.down = false;
      billing.resetBillingCache();
    }
  });
});
