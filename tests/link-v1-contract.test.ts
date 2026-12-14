import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Generation } from "@/lib/catalog/types";
import type { V1CatalogModel } from "@/lib/link-v1";
import { listenOnFreePort, startFakeBilling, type FakeBilling } from "./helpers/fake-billing";
import { startFakeComfy, TINY_PNG, type FakeComfy } from "./helpers/fake-comfy-runner";
import { appRequest, linkApp, params, readEvents, until } from "./helpers/link-v1";
import { tempDir } from "./helpers/temp-dir";

/**
 * The contract of the linked apps' API. Apps that were built against `/api/v1/` keep working for years, so the API only
 * grows: every route, every code, every field an answer has and every request an app sends is recorded under
 * tests/contract/v1, and this test holds the real routes against the record, both ways.
 *
 * - An answer with a field that isn't recorded fails: add the field to the record, as a new optional line.
 * - A recorded field that is no longer answered, or answers another type, fails: keep it. A recorded line is never
 *   changed or removed; a new need is a new optional field or a new route.
 * - A recorded request (requests.json) is sent as it is: it must still be read, and mean what it meant.
 *
 * A recorded shape says each field's type (`string`, `number`, `boolean`, joined with `|`), a list as `[shape]`,
 * another record as `$name`, a field that may be absent with a name that ends in `?`, and `opaque` for an object an
 * app keeps and sends back without reading inside. No answer carries null: a field with nothing to say is left out.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 60_000 });

const dir = tempDir("fuobe-link-v1-contract-");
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
const billing = await import("@/server/billing");
const v1 = await import("@/lib/link-v1");
const lines = await import("@/lib/link-lines");
const server = await import("@/server/link-v1");
const routes = {
  before: await import("@/app/api/v1/runs/check/route"),
  balance: await import("@/app/api/v1/balance/route"),
  button: await import("@/app/api/v1/button/route"),
  device: await import("@/app/api/v1/link/device/route"),
  token: await import("@/app/api/v1/link/token/route"),
  revoke: await import("@/app/api/v1/link/revoke/route"),
  site: await import("@/app/api/v1/site/route"),
  account: await import("@/app/api/v1/account/route"),
  catalog: await import("@/app/api/v1/catalog/route"),
  uploads: await import("@/app/api/v1/uploads/route"),
  check: await import("@/app/api/v1/uploads/check/route"),
  runs: await import("@/app/api/v1/runs/route"),
  run: await import("@/app/api/v1/runs/[id]/route"),
  cancel: await import("@/app/api/v1/runs/[id]/cancel/route"),
  events: await import("@/app/api/v1/runs/[id]/events/route"),
  preview: await import("@/app/api/v1/runs/[id]/preview/route"),
  files: await import("@/app/api/v1/files/[...ref]/route"),
};

// ---------------------------------------------------------------------------
// The record, and how an answer is held against it

const ROOT = path.resolve(__dirname, "..");
const RECORD = path.join(ROOT, "tests", "contract", "v1");
const API = path.join(ROOT, "src", "app", "api", "v1");

type Shape = string | [Shape] | { [field: string]: Shape };
interface Recorded {
  note: string;
  from: string[];
  shape: Shape;
}

const record = <T = Recorded,>(name: string): T => JSON.parse(fs.readFileSync(path.join(RECORD, `${name}.json`), "utf8")) as T;
const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);

/** Every optional field an answer was seen with, and every record an answer was held against. */
const seen = new Set<string>();
const used = new Set<string>();

/** What is wrong between a value and a recorded shape: nothing when the value is what the record says. */
function problems(value: unknown, shape: Shape, name: string, at = "", load: (name: string) => Shape = (n) => record(n).shape): string[] {
  if (typeof shape === "string") {
    if (shape.startsWith("$")) {
      used.add(shape.slice(1));
      return problems(value, load(shape.slice(1)), shape.slice(1), "", load);
    }
    const t = typeOf(value);
    // A value an app sends back as it is: an object, and nothing inside it is recorded or read.
    if (shape === "opaque") return t === "object" ? [] : [`${name}.json: ${at || "the answer"} is recorded as a value an app keeps and sends back (an object) and is now ${t}. Keep it an object.`];
    return shape.split("|").includes(t) ? [] : [`${name}.json: ${at || "the answer"} is recorded as ${shape} and is now ${t}. A recorded field never changes its type or its meaning: answer it as recorded, and add a new optional field for the new need.`];
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return [`${name}.json: ${at || "the answer"} is recorded as a list and is now ${typeOf(value)}. A recorded field never changes its type or its meaning: answer it as recorded.`];
    return value.flatMap((v, i) => problems(v, shape[0], name, `${at}[${i}]`, load));
  }
  if (typeOf(value) !== "object") return [`${name}.json: ${at || "the answer"} is recorded as an object and is now ${typeOf(value)}. A recorded field never changes its type or its meaning: answer it as recorded.`];
  const v = value as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(v)) {
    const field = key in shape ? key : `${key}?` in shape ? `${key}?` : null;
    if (!field) {
      out.push(`${name}.json: ${at ? `${at}.` : ""}${key} is new. /api/v1/ only grows: add "${key}?" to the recorded shape (a new field is optional for the apps there are), and change no line that is there.`);
      continue;
    }
    if (field.endsWith("?")) seen.add(`${name}:${at ? `${at.replace(/\[\d+\]/g, "[]")}.` : ""}${field}`);
    out.push(...problems(v[key], shape[field], name, `${at ? `${at}.` : ""}${key}`, load));
  }
  for (const field of Object.keys(shape)) {
    if (!field.endsWith("?") && !(field in v)) out.push(`${name}.json: ${at ? `${at}.` : ""}${field} is recorded and no longer answered. A recorded field is never removed or renamed: keep answering it.`);
  }
  return out;
}

/** Where an answer carries null (inside a value an app never reads, nothing is looked at). */
function nulls(value: unknown, shape: Shape | undefined, at = ""): string[] {
  if (shape === "opaque") return [];
  if (value === null) return [at || "the answer"];
  if (Array.isArray(value)) return value.flatMap((v, i) => nulls(v, Array.isArray(shape) ? shape[0] : undefined, `${at}[${i}]`));
  if (typeof value !== "object") return [];
  const inner = (key: string): Shape | undefined => {
    const sh = typeof shape === "string" && shape.startsWith("$") ? record(shape.slice(1)).shape : shape;
    return sh && typeof sh === "object" && !Array.isArray(sh) ? (sh[key] ?? sh[`${key}?`]) : undefined;
  };
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => {
    const sh = inner(k);
    const resolved = typeof sh === "string" && sh.startsWith("$") ? record(sh.slice(1)).shape : sh;
    return nulls(v, resolved, `${at ? `${at}.` : ""}${k}`);
  });
}

/** Hold an answer against its record. */
function holds(value: unknown, name: string): void {
  used.add(name);
  expect(problems(value, record(name).shape, name)).toEqual([]);
  expect(nulls(value, record(name).shape), `${name}.json: a field with nothing to say is left out. No answer of /api/v1/ carries null: these do`).toEqual([]);
}

/** Every optional field of a recorded shape, as `seen` names them. */
function optionals(shape: Shape, name: string, at = ""): string[] {
  if (typeof shape === "string") return [];
  if (Array.isArray(shape)) return optionals(shape[0], name, `${at}[]`);
  return Object.entries(shape).flatMap(([field, inner]) => [...(field.endsWith("?") ? [`${name}:${at ? `${at}.` : ""}${field}`] : []), ...optionals(inner, name, `${at ? `${at}.` : ""}${field.replace(/\?$/, "")}`)]);
}

// ---------------------------------------------------------------------------

type Run = import("@/lib/link-v1").V1Run;
type Refusal = { error: string; code: string };
const json = async <T,>(r: Response) => (await r.json()) as T;
const rid = () => `r-${crypto.randomUUID()}`;
const IMAGE = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" };
/** The records that aren't an answer's shape. */
const NOT_SHAPES = ["routes.json", "values.json", "requests.json"];
const shapeFiles = () => fs.readdirSync(RECORD).filter((f) => f.endsWith(".json") && !NOT_SHAPES.includes(f)).map((f) => f.replace(/\.json$/, ""));

interface Values {
  api: string[];
  codes: Record<string, number>;
  otherStatuses: Record<string, { status: number; when: string }>;
  headers: Record<string, string[]>;
  linkCodes: Record<string, number>;
  states: string[];
  lastStates: string[];
  needs: string[];
  kinds: string[];
  signIn: string[];
  cardTones: string[];
  lineTones: string[];
  units: Record<string, string>;
  absent: string;
  requestId: string;
  runId: string;
  eventId: string;
  files: string;
}

/** The recorded codes a route answered here, each with its recorded status. */
const answered = new Set<string>();

let token = "";
let other = "";
let accountId = "";
beforeAll(async () => {
  auth.setPassword("install password");
  accountId = auth.createAccount("contract@example.com", "long enough").id;
  token = (await linkApp(accountId)).accessToken;
  other = (await linkApp(auth.createAccount("contract-2@example.com", "long enough").id)).accessToken;
});
afterAll(async () => {
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN"]) delete process.env[k];
  await comfy.close();
  await service?.close();
});
beforeEach(() => {
  resetRates();
  comfy.opts.delayMs = 0;
});

/**
 * A stand-in for the service an install may set to speak for its runs: with it on, this Fuobe has lines to show beside
 * Run and in the account menu, a value to send back, and cards. Its words are its own ("7 units").
 */
let service: FakeBilling | undefined;
async function serviceOn(): Promise<FakeBilling> {
  service ??= await startFakeBilling();
  service.refuse = null;
  service.quoteAnswer = null;
  process.env.FUOBE_BILLING_URL = service.url;
  process.env.FUOBE_BILLING_TOKEN = "test-billing-token";
  delete process.env.FUOBE_HOSTED_FREE;
  billing.resetBillingCache();
  return service;
}
function serviceOff(): void {
  delete process.env.FUOBE_BILLING_URL;
  delete process.env.FUOBE_BILLING_TOKEN;
  process.env.FUOBE_HOSTED_FREE = "1";
  billing.resetBillingCache();
}

const app = (o: Parameters<typeof appRequest>[1] = {}) => ({ bearer: token, ...o });
const start = (body: Record<string, unknown> = {}, o = app()) => routes.runs.POST(appRequest("/api/v1/runs", { ...o, body: { ...IMAGE, requestId: rid(), ...body } }));
const read = (id: string, o = app()) => routes.run.GET(appRequest(`/api/v1/runs/${id}`, o), params({ id }));
const fileOf = (url: string, o = app()) => routes.files.GET(appRequest(url, o), params({ ref: url.slice(v1.V1_FILES.length).split("/") }));
const done = (id: string) => until(async () => { const run = (await json<{ run: Run }>(await read(id))).run; return v1.finalState(run.state) ? run : null; });

describe("the record itself", () => {
  it("says to add, never to change: a new field, a field that left and a field of another type each fail with their own words", () => {
    const load = () => ({ id: "string" }) as Shape;
    const was: Shape = { id: "string", "note?": "string", items: ["$item"], "kept?": "opaque" };
    expect(problems({ id: "a", items: [{ id: "b" }] }, was, "x", "", load)).toEqual([]);
    expect(problems({ id: "a", items: [], extra: 1 }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: extra is new\. \/api\/v1\/ only grows: add "extra\?" to the recorded shape/)]);
    expect(problems({ items: [] }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: id is recorded and no longer answered\. A recorded field is never removed or renamed/)]);
    expect(problems({ id: 7, items: [] }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: id is recorded as string and is now number\. A recorded field never changes its type/)]);
    expect(problems({ id: "a", items: [{ id: "b", more: true }] }, was, "x", "", load)).toEqual([expect.stringMatching(/^item\.json: more is new\./)]);
    expect(problems({ id: "a", items: {} }, was, "x", "", load)).toEqual([expect.stringMatching(/items is recorded as a list and is now object/)]);
    // A value an app keeps and sends back: an object, whatever is inside it.
    expect(problems({ id: "a", items: [], kept: { anything: [1, null, { at: "all" }] } }, was, "x", "", load)).toEqual([]);
    expect(problems({ id: "a", items: [], kept: "words" }, was, "x", "", load)).toEqual([expect.stringMatching(/kept is recorded as a value an app keeps and sends back/)]);
    // No answer carries null.
    expect(nulls({ id: "a", note: null, items: [{ id: null }], kept: { inside: null } }, { id: "string", "note?": "string", items: [{ id: "string" }], "kept?": "opaque" })).toEqual(["note", "items[0].id"]);
  });

  it("every route there is is recorded, and no recorded route has left", () => {
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
        const p = path.join(folder, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name === "route.ts") {
          const at = `/api/v1/${path.relative(API, folder).split(path.sep).join("/")}`;
          for (const m of fs.readFileSync(p, "utf8").matchAll(/^export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm)) found.push(`${m[1]} ${at}`);
        }
      }
    };
    walk(API);
    const recorded = record<{ routes: string[] }>("routes").routes;
    expect(recorded.filter((r) => !found.includes(r)), "A recorded route is never removed or renamed: keep it. These are recorded in tests/contract/v1/routes.json and are gone").toEqual([]);
    expect(found.filter((r) => !recorded.includes(r)), "A new route: add it to tests/contract/v1/routes.json, and record its answer and a request beside it. Change no line that is there").toEqual([]);
  });

  it("every recorded route has a recorded answer and a recorded request", () => {
    const answers = shapeFiles().flatMap((f) => record(f).from);
    const sent = record<{ requests: RecordedRequest[] }>("requests").requests.map((r) => r.route);
    for (const route of record<{ routes: string[] }>("routes").routes) {
      expect(answers.some((a) => a.startsWith(route)), `${route} has no recorded answer: add one under tests/contract/v1`).toBe(true);
      expect(sent, `${route} has no recorded request: add one to tests/contract/v1/requests.json`).toContain(route);
    }
  });

  it("the codes, their statuses, the states, the kinds and the versions are as recorded, and none has left", () => {
    const values = record<Values>("values");
    const ADD = "A new value: add it to tests/contract/v1/values.json. A recorded one is never changed or removed";
    /** A list of values both sides know: every recorded one is still there, and every one there is is recorded. */
    const same = (now: readonly string[], recorded: string[], what: string) => {
      for (const v of recorded) expect(now, `${what} ${v} is recorded: keep it`).toContain(v);
      expect([...now].filter((v) => !recorded.includes(v)), ADD).toEqual([]);
    };
    for (const [code, status] of Object.entries(values.codes)) {
      expect(v1.V1_CODES, `${code} is recorded: keep it`).toContain(code);
      expect(v1.V1_STATUS[code as keyof typeof v1.V1_STATUS], `${code} is recorded with ${status}: keep it`).toBe(status);
      const r = server.v1Error(code as (typeof v1.V1_CODES)[number]);
      expect(r.status).toBe(status);
      for (const h of values.headers[code] ?? []) expect(r.headers.get(h), `${code} sends ${h}`).toBeTruthy();
    }
    expect([...v1.V1_CODES].filter((c) => !(c in values.codes)), ADD).toEqual([]);
    expect(Object.keys(values.otherStatuses).sort()).toEqual(["invalid", "not-here"]);
    expect(values.otherStatuses["not-here"].status).toBe(v1.V1_OFF_STATUS);
    same(v1.V1_STATES, values.states, "state");
    expect(v1.V1_STATES.filter((s) => v1.finalState(s))).toEqual(values.lastStates);
    same(v1.API_VERSIONS, values.api, "version");
    same(v1.V1_KINDS, values.kinds, "kind");
    same(v1.V1_SIGN_IN, values.signIn, "way to sign in");
    same(lines.V1_CARD_TONES, values.cardTones, "card look");
    same(lines.V1_LINE_TONES, values.lineTones, "line look");
    expect(v1.REQUEST_ID.source).toBe(values.requestId);
    expect(v1.RUN_ID.source).toBe(values.runId);
    expect(v1.V1_FILES).toBe(values.files);
    // Seconds, never milliseconds: how long to wait before the same request is sent again.
    const later = Number(server.v1Error("try-later").headers.get("retry-after"));
    expect(later).toBeGreaterThanOrEqual(1);
    expect(later).toBeLessThanOrEqual(3600);
    expect(Number(server.v1Error("try-later", { retryAfterS: 10 ** 9 }).headers.get("retry-after"))).toBeLessThanOrEqual(24 * 3600);
  });
});

describe("every answer is as recorded", () => {
  let run: Run;
  let end: Run;
  const values = () => record<Values>("values");

  it("the site, the account and the catalog", async () => {
    const site = await routes.site.GET(appRequest("/api/v1/site"));
    expect(site.status).toBe(200);
    const said = await json<import("@/lib/link-v1").V1Site>(site);
    holds(said, "site");
    for (const way of said.signIn) expect(values().signIn).toContain(way);
    // The newest app version is said when this Fuobe knows one: held against the record all the same.
    holds({ ...said, appVersion: "1.2.0" }, "site");
    // A Fuobe that asks for the newest version gets the release and its signature, and the signed changes of the
    // trusted keys when there are any: held against the record all the same.
    holds({ ...said, appVersion: "1.2.0", newest: { release: "{}", signature: "c2lnbmF0dXJl", keys: [{ keys: ["a2V5"], signature: "c2lnbmF0dXJl" }] } }, "site");
    const account = await routes.account.GET(appRequest("/api/v1/account", app()));
    expect(account.status).toBe(200);
    holds(await account.json(), "account");
    const catalog = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    expect(catalog.status).toBe(200);
    expect(catalog.headers.get("etag")).toBeTruthy();
    const body = await json<import("@/lib/link-v1").V1Catalog>(catalog);
    holds(body, "catalog");
    for (const item of [...body.models, ...body.apps, ...body.options]) if (item.needs) expect(values().needs).toContain(item.needs.kind);
    for (const m of body.models) expect(values().kinds, `${m.id} is of a kind that isn't recorded: add it to tests/contract/v1/values.json`).toContain(m.kind);
    // The largest job a model is made at is said where the GPUs have a ceiling: held against the record all the same.
    const sized = { id: "a-model", name: "A model", kind: "video", ops: ["t2v"], here: true, most: { megapixels: 2, seconds: 10 } } satisfies V1CatalogModel;
    holds({ ...body, models: [sized] }, "catalog");
    const elsewhere = { id: "b-model", name: "B model", kind: "video", ops: ["t2v"], here: false, label: "Self-hosted", needs: { kind: "gpu", memoryGb: 48, linux: true, files: true, orKey: "fal" } } satisfies V1CatalogModel;
    holds({ ...body, models: [elsewhere] }, "catalog");
    // With no GPUs of this Fuobe's own for accounts, every app says where it runs instead.
    delete process.env.FUOBE_HOSTED_RUNS;
    globalThis.__fuobeLinkCatalogs?.clear();
    try {
      const own = await json<import("@/lib/link-v1").V1Catalog>(await routes.catalog.GET(appRequest("/api/v1/catalog", app())));
      holds(own, "catalog");
      expect(own.apps.some((a) => a.label && a.needs)).toBe(true);
      holds(await (await routes.site.GET(appRequest("/api/v1/site"))).json(), "site");
    } finally {
      process.env.FUOBE_HOSTED_RUNS = "1";
      globalThis.__fuobeLinkCatalogs?.clear();
    }
  });

  it("a file sent, and a check of the files the account has", async () => {
    const bytes = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));
    const sent = await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes, headers: { "content-type": "image/png", "x-file-name": "picture.png" } })));
    expect(sent.status).toBe(201);
    const upload = await json<{ file: { url: string; kind: string; size: number } }>(sent);
    holds(upload, "upload");
    // A size is in bytes, and a kind is one of the recorded ones.
    expect(upload.file.size).toBe(bytes.byteLength);
    expect(values().kinds).toContain(upload.file.kind);
    const fingerprint = { sha256: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.byteLength };
    const check = await routes.check.POST(appRequest("/api/v1/uploads/check", app({ body: { files: [fingerprint, { sha256: "0".repeat(64), size: 5 }] } })));
    expect(check.status).toBe(200);
    holds(await check.json(), "uploads-check");
    used.add("bytes");
    const whole = await fileOf(upload.file.url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await whole.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    const part = await fileOf(upload.file.url, app({ headers: { range: "bytes=0-3" } }));
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 0-3/${bytes.byteLength}`);
  });

  it("a run: made, asked for again, read, listed, followed and stopped", async () => {
    const requestId = rid();
    const made = await start({ requestId });
    expect(made.status).toBe(201);
    const first = await json<{ run: Run }>(made);
    holds(first, "run-answer");
    run = first.run;
    expect(values().states).toContain(run.state);
    // A time is in milliseconds since 1970.
    expect(Math.abs(run.createdAt - Date.now())).toBeLessThan(10 * 60_000);
    expect(run.id).toMatch(new RegExp(values().runId));
    const again = await start({ requestId });
    expect(again.status).toBe(200);
    holds(await again.json(), "run-answer");
    end = (await done(run.id))!;
    holds({ run: end }, "run-answer");
    expect(end.outputs.length).toBe(1);
    for (const o of end.outputs) expect(values().kinds).toContain(o.kind);
    const list = await routes.runs.GET(appRequest("/api/v1/runs?count=10", app()));
    expect(list.status).toBe(200);
    holds(await list.json(), "runs-list");
    const stream = await routes.events.GET(appRequest(`/api/v1/runs/${run.id}/events`, app()), params({ id: run.id }));
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const { events, ended } = await readEvents(stream);
    expect(ended).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) {
      holds(e, "run-event");
      expect(e.event).toBe("run");
      expect(e.id).toMatch(new RegExp(values().eventId));
    }
    comfy.opts.delayMs = 20_000;
    const going = (await json<{ run: Run }>(await start())).run;
    const stopped = await routes.cancel.POST(appRequest(`/api/v1/runs/${going.id}/cancel`, app({ method: "POST" })), params({ id: going.id }));
    expect(stopped.status).toBe(200);
    holds(await stopped.json(), "run-answer");
    // A run that has ended has no preview picture; while one works, the picture is a JPEG at the run's `preview`.
    expect((await routes.preview.GET(appRequest(`/api/v1/runs/${run.id}/preview?n=0`, app()), params({ id: run.id }))).status).toBe(404);
  });

  it("a run in every state it has, with every field it may carry", () => {
    const row = (g: Partial<Generation>): Generation => ({ id: "g1", status: "queued", progress: null, createdAt: 1, outputs: [], ...g }) as Generation;
    const ref = { id: "0".repeat(20), requestId: "request-1", createdAt: 1 };
    const card = lines.cardOf("https://example.com", { title: "One more step", text: "Words.", tone: "info", action: { label: "Open", url: "/step" } })!;
    const cases: [Generation[], { continueUrl?: string; card?: import("@/lib/link-lines").V1Card }][] = [
      [[row({ queue: { place: 3, etaSeconds: 40 } })], {}],
      [[row({ queue: { place: 1, etaSeconds: null, unknown: true } })], {}],
      [[row({ queue: { place: 1, etaSeconds: null, held: "service" } })], { continueUrl: "https://example.com/step", card }],
      [[row({ status: "running", progress: 0.4, preview: "/api/generations/g1/preview?at=12" })], {}],
      [[row({ status: "failed", error: "This run couldn't finish. Not charged." })], {}],
      [[row({ status: "canceled" })], {}],
      [
        [
          row({
            status: "succeeded",
            outputs: [
              { url: "/api/files/generations/a.mp4", kind: "video", contentType: "video/mp4", width: 1280, height: 720, meta: { poster: "/api/files/generations/a.jpg" } },
              { url: "/api/files/generations/a.txt", kind: "text", contentType: "text/plain", text: "words" },
              { url: "https://elsewhere.example.com/not-a-stored-file.png", kind: "image" },
            ],
          }),
        ],
        {},
      ],
    ];
    const states = cases.map(([rows, extras]) => {
      const made = v1.v1Run(ref, rows, extras)!;
      holds({ run: made }, "run-answer");
      // Nothing a run says of its own is about what it costs, how much of anything is left, or why it waits. (A failed
      // run's words are this Fuobe's own, as its pages show them: "Not charged." stays where they say it.)
      const { card: _card, error: _error, ...own } = made;
      void [_card, _error];
      expect(JSON.stringify(own)).not.toMatch(/charged|held|service|reason/i);
      return made;
    });
    expect(states.map((r) => r.state)).toEqual(["waiting", "waiting", "waiting", "working", "did-not-finish", "stopped", "done"]);
    // The wait is in seconds; one that isn't known is left out.
    expect(states[0].line).toEqual({ place: 3, waitSeconds: 40 });
    expect(states[1].line).toEqual({ place: 1 });
    expect(states[2]).toMatchObject({ continueUrl: "https://example.com/step", card: { title: "One more step", text: "Words.", tone: "info", link: { label: "Open", url: "https://example.com/step" } } });
    expect(states[2].line).toBeUndefined();
    // How far along is 0 to 1, said only while it works.
    expect(states[3]).toMatchObject({ progress: 0.4, preview: `/api/v1/runs/${ref.id}/preview?n=0&at=12` });
    for (const i of [0, 1, 2, 4, 5, 6]) expect("progress" in states[i], String(i)).toBe(false);
    // A failed run's words are passed on as this Fuobe's own pages show them, "Not charged." included.
    expect(states[4].error).toBe("This run couldn't finish. Not charged.");
    expect(v1.v1Run(ref, [row({ status: "failed", error: "  This run couldn't finish.  " })])!.error).toBe("This run couldn't finish.");
    expect("error" in v1.v1Run(ref, [row({ status: "failed", error: "  " })])!).toBe(false);
    expect(states[6].outputs).toEqual([
      { url: "/api/v1/files/generations/a.mp4", kind: "video", contentType: "video/mp4", width: 1280, height: 720, poster: "/api/v1/files/generations/a.jpg" },
      { url: "/api/v1/files/generations/a.txt", kind: "text", contentType: "text/plain", text: "words" },
    ]);
    // An address and a card are only given while the run waits.
    const ended = v1.v1Run(ref, [row({ status: "succeeded" })], { continueUrl: "https://example.com/step", card })!;
    expect(ended.continueUrl).toBeUndefined();
    expect(ended.card).toBeUndefined();
    expect(v1.v1Run(ref, [], {})).toBeNull();
    // Several rows are one run: working while any of them works, done when any made a result.
    expect(v1.v1Run(ref, [row({ status: "succeeded" }), row({ id: "g2" })], {})!.state).toBe("working");
    expect(v1.v1Run(ref, [row({ status: "succeeded" }), row({ id: "g2", status: "failed", error: "x" })], {})!.state).toBe("done");
    expect(v1.v1Run(ref, [row({ status: "canceled" }), row({ id: "g2", status: "failed", error: "No." })], {})).toMatchObject({ state: "did-not-finish", error: "No." });
  });

  it("what this Fuobe says before a run, in the account menu and on a card, with every part each may carry", async () => {
    const SITE_ADDRESS = "https://fuobe.example.com";
    // With nothing set up to say it, each answers its one shape with nothing to show.
    const before = await routes.before.POST(appRequest("/api/v1/runs/check", app({ body: { ...IMAGE } })));
    expect(before.status).toBe(200);
    holds(await before.json(), "check");
    const menu = await routes.balance.GET(appRequest("/api/v1/balance", app()));
    expect(menu.status).toBe(200);
    const nothing = await menu.json();
    expect(nothing).toEqual({ lines: [] });
    holds(nothing, "balance");
    // And every part, made by the functions the routes answer with, from what this Fuobe's own pages are given.
    const link = { label: "Open", url: "/account/somewhere" };
    const offer = { key: "a.key", label: "Tell me", text: "A line with the button." };
    const quote = { allowed: true, amount: 7, priceVersion: "v7", text: "7 units", sub: "from your test balance" };
    // (The value to send back is made by the server, which signs it; here, a stand-in maker.)
    const shown = (price: { amount: number; priceVersion: string }) => ({ ...price, until: 1, sign: "made-here" });
    const on = lines.checkOf(SITE_ADDRESS, { place: "pool", quote: { ...quote, action: link, offer }, line: { place: 2, etaSeconds: 30 } }, { shown });
    holds(on, "check");
    expect(Object.keys(on).sort()).toEqual(["button", "line", "lines", "link", "run", "shown"]);
    const off = lines.checkOf(SITE_ADDRESS, { place: "pool", quote: { ...quote, allowed: false } }, { shown, needs: { kind: "gpu", memoryGb: 24 } });
    holds(off, "check");
    expect(off).toMatchObject({ run: false, needs: { kind: "gpu" } });
    const card = lines.cardOf(SITE_ADDRESS, { title: "A title", text: "Words.", tone: "info", links: [{ label: "More", url: "https://pay.example.com/more" }], action: link, offer, quote }, { shown })!;
    expect(Object.keys(card).sort()).toEqual(["button", "lines", "link", "links", "shown", "text", "title", "tone"]);
    for (const t of [card.tone]) expect(values().cardTones).toContain(t);
    const menuLines = lines.balanceOf(SITE_ADDRESS, {
      chip: "70 units",
      text: "70 units left",
      sub: "A smaller line.",
      detail: [{ label: "Today", text: "70 units", bar: 30, tone: "warn", note: "A note.", image: "/pictures/a.png" }],
      action: link,
      offer,
    });
    holds(menuLines, "balance");
    // A bar is 0 to 100, a look is one of the recorded ones, and every address is a full one.
    expect(menuLines.lines[0]).toMatchObject({ bar: 30, picture: `${SITE_ADDRESS}/pictures/a.png` });
    expect(values().lineTones).toContain(menuLines.lines[0].tone);
    expect(menuLines.link!.url).toBe(`${SITE_ADDRESS}/account/somewhere`);
    // A press of a button answers with the line to show for it, when there is one.
    holds({ text: "Thanks, noted." }, "button-answer");
    holds({}, "button-answer");
    // The card, on a refusal (and, with the account's page, when the card has no link of its own).
    const refusal = server.v1Error("action-needed", { card, accountUrl: `${SITE_ADDRESS}/settings#account` });
    expect(refusal.status).toBe(values().codes["action-needed"]);
    holds(await refusal.json(), "error");
  });

  it("the same answers as the routes give them with a service set: before a run, the account menu, a button's press, and a run that isn't started as asked", async () => {
    const svc = await serviceOn();
    try {
      const link = { label: "Open", url: "/account/somewhere" };
      const offer = { key: "more.please", label: "Tell me", text: "A line with the button." };
      const check = async () => {
        const r = await routes.before.POST(appRequest("/api/v1/runs/check", app({ body: { ...IMAGE } })));
        expect(r.status).toBe(200);
        return json<import("@/lib/link-lines").V1Check>(r);
      };
      // Before a run, Run on: the lines, the place in line, the link, the button and the value to send back.
      svc.quoteAnswer = { allowed: true, amount: 7, priceVersion: "v7", text: "7 units", sub: "from your test balance", etaS: 7, action: link, offer };
      const on = await check();
      holds(on, "check");
      expect(Object.keys(on).sort()).toEqual(["button", "line", "lines", "link", "run", "shown"]);
      expect(on).toMatchObject({ run: true, lines: [{ text: "7 units", sub: "from your test balance" }], link: { url: "http://localhost:3000/account/somewhere" }, button: offer });
      // Run off: the words, the link and the button, and no value.
      svc.quoteAnswer = { allowed: false, amount: 0, priceVersion: "", code: "limit", text: "Words for now.", action: link, offer };
      billing.resetBillingCache();
      const off = await check();
      holds(off, "check");
      expect(Object.keys(off).sort()).toEqual(["button", "lines", "link", "run"]);
      expect(off.run).toBe(false);
      // The account menu's lines.
      const menu = await routes.balance.GET(appRequest("/api/v1/balance?zone=Asia/Kolkata", app()));
      expect(menu.status).toBe(200);
      const menuLines = await json<import("@/lib/link-lines").V1Balance>(menu);
      holds(menuLines, "balance");
      expect(menuLines.lines.length).toBeGreaterThan(0);
      expect(Object.keys(menuLines).sort()).toEqual(["chip", "lines", "text"]);
      // A press of the button: the line to show for it.
      const pressed = await routes.button.POST(appRequest("/api/v1/button", app({ body: { key: offer.key } })));
      expect(pressed.status).toBe(200);
      const line = await pressed.json();
      holds(line, "button-answer");
      expect(line).toEqual({ text: expect.any(String) });
      // A run sent with nothing from the check: the card with the lines to show and the value to send back.
      svc.quoteAnswer = null;
      billing.resetBillingCache();
      const bare = await start();
      expect(bare.status).toBe(values().codes["action-needed"]);
      const again = await json<Refusal & { card: import("@/lib/link-lines").V1Card }>(bare);
      holds(again, "error");
      expect(Object.keys(again).sort()).toEqual(["card", "code", "error"]);
      expect(Object.keys(again.card).sort()).toEqual(["lines", "shown"]);
      answered.add("action-needed");
      // A run the service says no to: its card, with its title, words, look, link and button.
      svc.refuse = { code: "limit", text: "The service's own words.", title: "A title", tone: "info", action: link, offer };
      const no = await start({ shown: again.card.shown });
      expect(no.status).toBe(values().codes["action-needed"]);
      const refusal = await json<Refusal & { card: import("@/lib/link-lines").V1Card }>(no);
      holds(refusal, "error");
      expect(Object.keys(refusal.card).sort()).toEqual(["button", "link", "text", "title", "tone"]);
      // And with no link or button of its own, the account's page is where the person goes.
      svc.refuse = { code: "limit", text: "The service's own words." };
      const plain = await json<Refusal & { accountUrl?: string }>(await start({ shown: again.card.shown }));
      holds(plain, "error");
      expect(plain.accountUrl).toMatch(/^http:\/\/localhost:3000\//);
    } finally {
      serviceOff();
    }
  });

  it("every refusal: one shape, a recorded code, and that code's status", async () => {
    const refused = async (r: Response, code: string, status = values().codes[code]) => {
      expect(r.status, code).toBe(status);
      const body = await json<Refusal>(r);
      holds(body, "error");
      expect(body.code).toBe(code);
      expect(body.error).toBeTruthy();
      for (const h of values().headers[code] ?? []) expect(r.headers.get(h), `${code} sends ${h}`).toBeTruthy();
      answered.add(code);
      return body;
    };
    await refused(await routes.account.GET(appRequest("/api/v1/account")), "sign-in-again");
    await refused(await read("0".repeat(20)), "not-found");
    await refused(await read(run.id, { bearer: other }), "not-found");
    await refused(await start({ requestId: "short" }), "invalid");
    await refused(await start({ modelId: "a-model-from-next-year" }), "update-app");
    await refused(await start({ inputs: { images: [end.outputs[0].url] } }, { bearer: other }), "upload-again");
    await refused(await start({ pad: "y".repeat(2 * 1024 * 1024) }), "too-big");
    await refused(await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes: new Uint8Array(TINY_PNG), headers: { "content-type": "image/png", origin: "http://elsewhere.example" } }))), "declined");
    let last = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    for (let i = 0; i < 61 && last.status !== 429; i++) last = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    await refused(last, "too-many");
    await refused(await server.v1Safe(() => { throw new Error("anything at all"); }), "try-later");
    // The person has something to do: no room is left for the account's files, and its page is where they make some.
    db().prepare("INSERT INTO assets (id, kind, name, rel_path, content_type, size, source, created_at, account_id) VALUES ('contract-full', 'image', 'a.png', 'uploads/contract-full.png', 'image/png', ?, 'upload', ?, ?)").run(10 ** 12, Date.now(), accountId);
    try {
      const full = await refused(await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes: new Uint8Array(TINY_PNG), headers: { "content-type": "image/png" } }))), "action-needed");
      expect((full as { accountUrl?: string }).accountUrl).toMatch(/^http:\/\/localhost:3000\//);
    } finally {
      db().prepare("DELETE FROM assets WHERE id = 'contract-full'").run();
    }
  });

  it("not-here, 409: this Fuobe's GPUs don't take the run, and the answer says where it runs", async () => {
    const r = await start({ loras: [{ file: "x.safetensors", url: "https://huggingface.co/x/x.safetensors" }] });
    expect(r.status).toBe(values().codes["not-here"]);
    const body = await json<Refusal & { label?: string; needs?: { kind: string } }>(r);
    holds(body, "error");
    expect(body).toMatchObject({ code: "not-here", label: expect.any(String), needs: { kind: "gpu" } });
    answered.add("not-here");
  });

  it("not-here, 404: the API is off on this Fuobe, and every route answers as if it weren't there", async () => {
    delete process.env.FUOBE_ACCOUNT_APPS;
    try {
      for (const r of [await routes.site.GET(appRequest("/api/v1/site")), await read(run.id), await routes.before.POST(appRequest("/api/v1/runs/check", app({ body: { ...IMAGE } }))), await routes.balance.GET(appRequest("/api/v1/balance", app()))]) {
        expect(r.status).toBe(values().otherStatuses["not-here"].status);
        const body = await json<Refusal>(r);
        holds(body, "error");
        expect(Object.keys(body).sort()).toEqual(["code", "error"]);
        expect(body.code).toBe("not-here");
      }
    } finally {
      process.env.FUOBE_ACCOUNT_APPS = "1";
    }
  });

  it("invalid, 416: a range a file doesn't have, in the one shape", async () => {
    const bytes = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));
    const sent = await json<{ file: { url: string } }>(await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes, headers: { "content-type": "image/png" } }))));
    const r = await fileOf(sent.file.url, app({ headers: { range: `bytes=${bytes.byteLength + 10}-` } }));
    expect(r.status).toBe(values().otherStatuses.invalid.status);
    expect(r.headers.get("content-range")).toBe(`bytes */${bytes.byteLength}`);
    const body = await json<Refusal>(r);
    holds(body, "error");
    expect(body.code).toBe("invalid");
  });
});

// ---------------------------------------------------------------------------
// The recorded requests

interface RecordedRequest {
  name: string;
  /** The route, as routes.json names it. */
  route: string;
  /** The address asked for, when it isn't the route's own (a query, a run's id). */
  path?: string;
  /** Sent with the app's token (the default), or with none. */
  token?: boolean;
  headers?: Record<string, string>;
  /** Sent as JSON, as a form, or as a file's bytes. */
  body?: unknown;
  form?: Record<string, string>;
  bytes?: string;
  /** Something the test does first (a person's Allow in a browser). */
  before?: string;
  /**
   * Sent to a Fuobe with a service set to speak for its runs (a stand-in here): `$shown` is then the value its check
   * before the run gives, and the run made is the one that value was set aside for.
   */
  service?: boolean;
  /** Parts of the answer kept for the requests after it. */
  keep?: Record<string, string>;
  /** What the request means: the status, the record its answer is held against, parts of the answer, and what was made. */
  means: {
    status: number;
    record?: string;
    answer?: unknown;
    headers?: Record<string, string>;
    made?: { rows: number; feature: string; modelId: string; op: string; kind: string; prompt: string; request?: Record<string, unknown> };
    madeNothing?: boolean;
    storedName?: string;
    runs?: number;
    after?: string;
    events?: number;
    ended?: boolean;
    notAgain?: string;
    device?: { appName: string };
    grant?: { appName: string; appVersion: string; installId: string };
  };
}

describe("every recorded request is still read, and means what it meant", () => {
  const SAME = (name: string) =>
    `tests/contract/v1/requests.json: "${name}" is a request apps send. It must still be read, and mean what it meant: keep reading every field of it as it was. /api/v1/ only grows: add a new optional field or a new route for a new need, and change no recorded request (add a new one instead)`;
  /** What the test fills in. */
  const ctx: Record<string, unknown> = {};
  /** A recorded value with what the test fills in: `$name` alone is the value itself, inside words it is put in. */
  const filled = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v in ctx) return ctx[v];
      let out = v;
      for (const k of Object.keys(ctx).sort((a, b) => b.length - a.length)) if (typeof ctx[k] === "string" || typeof ctx[k] === "number") out = out.split(k).join(String(ctx[k]));
      return out;
    }
    if (Array.isArray(v)) return v.map(filled);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).flatMap(([k, inner]) => (typeof inner === "string" && inner.startsWith("$") && inner in ctx && ctx[inner] === undefined ? [] : [[k, filled(inner)]])));
    return v;
  };
  const at = (v: unknown, dotted: string): unknown => dotted.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), v);
  const rowsOf = () => (db().prepare("SELECT COUNT(*) AS n FROM generations WHERE json_extract(request_json, '$.account') = ?").get(accountId) as { n: number }).n;

  /** Send a request to its route, as an app does. */
  const send = (r: RecordedRequest): Promise<Response> | Response => {
    const address = String(filled(r.path ?? r.route.split(" ")[1]));
    const form = r.form ? new TextEncoder().encode(new URLSearchParams(filled(r.form) as Record<string, string>).toString()) : undefined;
    const request = appRequest(address, {
      method: r.route.split(" ")[0],
      ...(r.token !== false && { bearer: token }),
      ...(r.body !== undefined && { body: filled(r.body) }),
      ...(r.bytes && { bytes: filled(r.bytes) as Uint8Array }),
      ...(form && { bytes: form }),
      headers: { ...(form && { "content-type": "application/x-www-form-urlencoded" }), ...(filled(r.headers ?? {}) as Record<string, string>) },
    });
    const id = /^\/api\/v1\/runs\/([^/?]+)/.exec(address)?.[1] ?? "";
    switch (r.route) {
      case "GET /api/v1/site":
        return routes.site.GET(request);
      case "GET /api/v1/account":
        return routes.account.GET(request);
      case "GET /api/v1/catalog":
        return routes.catalog.GET(request);
      case "GET /api/v1/balance":
        return routes.balance.GET(request);
      case "POST /api/v1/button":
        return routes.button.POST(request);
      case "POST /api/v1/uploads":
        return routes.uploads.POST(request);
      case "POST /api/v1/uploads/check":
        return routes.check.POST(request);
      case "POST /api/v1/runs":
        return routes.runs.POST(request);
      case "GET /api/v1/runs":
        return routes.runs.GET(request);
      case "POST /api/v1/runs/check":
        return routes.before.POST(request);
      case "GET /api/v1/runs/[id]":
        return routes.run.GET(request, params({ id }));
      case "POST /api/v1/runs/[id]/cancel":
        return routes.cancel.POST(request, params({ id }));
      case "GET /api/v1/runs/[id]/events":
        return routes.events.GET(request, params({ id }));
      case "GET /api/v1/runs/[id]/preview":
        return routes.preview.GET(request, params({ id }));
      case "GET /api/v1/files/[...ref]":
        return routes.files.GET(request, params({ ref: address.split("?")[0].slice(v1.V1_FILES.length).split("/") }));
      case "POST /api/v1/link/device":
        return routes.device.POST(request);
      case "POST /api/v1/link/token":
        return routes.token.POST(request);
      case "POST /api/v1/link/revoke":
        return routes.revoke.POST(request);
      default:
        throw new Error(`${r.route} is recorded in requests.json and this test doesn't know how to send it: add it here`);
    }
  };

  it("each one, sent as it is recorded", async () => {
    // What the recorded requests name: a file the account sent, a run of its own that is done, one still going.
    const png = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));
    const mine = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));
    const sent = await json<{ file: { url: string } }>(await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes: mine, headers: { "content-type": "image/png" } }))));
    const doneRun = (await done((await json<{ run: Run }>(await start())).run.id))!;
    comfy.opts.delayMs = 20_000;
    const going = (await json<{ run: Run }>(await start())).run;
    const first = await readEvents(await routes.events.GET(appRequest(`/api/v1/runs/${going.id}/events`, app()), params({ id: going.id })), { until: () => true });
    const page = await json<{ runs: Run[]; cursor: string }>(await routes.runs.GET(appRequest("/api/v1/runs?count=1", app())));
    const checked = await json<{ shown?: unknown }>(await routes.before.POST(appRequest("/api/v1/runs/check", app({ body: { ...IMAGE } }))));
    const link = async (email: string) => {
      const verifier = crypto.randomBytes(32).toString("base64url");
      const code = apps.issueCode(auth.createAccount(email, "long enough").id, {
        redirectUri: "http://localhost:3412/api/link/callback",
        address: "http://localhost:3412",
        challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
        state: "state-1",
        appName: "Fuobe",
        appVersion: "0.1.0",
        installId: "install-a",
      });
      return { code, verifier };
    };
    const [one, two] = [await link("contract-code-1@example.com"), await link("contract-code-2@example.com")];
    const refreshed = await linkApp(auth.createAccount("contract-refresh@example.com", "long enough").id);
    const revokeOwner = auth.createAccount("contract-revoke@example.com", "long enough").id;
    const [revokeA, revokeB] = [await linkApp(revokeOwner, { installId: "revoke-a" }), await linkApp(revokeOwner, { installId: "revoke-b" })];
    Object.assign(ctx, {
      $png: png,
      $pngSize: png.byteLength,
      $upload: sent.file.url,
      $sha: crypto.createHash("sha256").update(mine).digest("hex"),
      $size: mine.byteLength,
      $etag: (await routes.catalog.GET(appRequest("/api/v1/catalog", app()))).headers.get("etag"),
      $run: doneRun.id,
      $going: going.id,
      $goingEvent: first.events[0].id,
      $cursor: page.cursor,
      $first: page.runs[0].id,
      $shown: checked.shown,
      $code: one.code,
      $verifier: one.verifier,
      $code2: two.code,
      $verifier2: two.verifier,
      $redirect: "http://localhost:3412/api/link/callback",
      $refresh: refreshed.refreshToken,
      $refreshGrant: refreshed.grant.id,
      $revokeAccess: revokeA.accessToken,
      $revokeRefresh: revokeB.refreshToken,
    });
    const before: Record<string, () => void> = {
      "allow-device": () => {
        const waiting = apps.deviceForUserCode(String(ctx.$userCode));
        if (!waiting || !apps.decideDevice(waiting.id, accountId, true)) throw new Error("no code waits to be allowed");
      },
    };

    for (const r of record<{ requests: RecordedRequest[] }>("requests").requests) {
      const say = SAME(r.name);
      const m = r.means;
      if (r.before) before[r.before]();
      // (The run still going is stopped by the record before the record makes runs of its own: those finish at once.)
      if (m.made) comfy.opts.delayMs = 0;
      const svc = r.service ? await serviceOn() : null;
      if (svc) {
        // The value this Fuobe's check gives for this very run, as an app gets it just before it sends the run.
        const { requestId: _requestId, shown: _shown, ...run } = filled(r.body) as Record<string, unknown>;
        void [_requestId, _shown];
        ctx.$shown = (await json<{ shown?: unknown }>(await routes.before.POST(appRequest("/api/v1/runs/check", app({ body: run }))))).shown;
        expect(ctx.$shown, say).toBeTruthy();
        expect((filled(r.body) as { shown?: unknown }).shown, say).toEqual(ctx.$shown);
      }
      const rows = rowsOf();
      const res = await send(r);
      expect(res.status, say).toBe(m.status);
      for (const [h, v] of Object.entries(m.headers ?? {})) expect(res.headers.get(h), say).toBe(String(filled(v)));
      const stream = m.events !== undefined || m.notAgain !== undefined;
      const isJson = !stream && (res.headers.get("content-type") ?? "").includes("application/json");
      const answer = isJson ? await res.json() : null;
      if (stream) {
        const read = await readEvents(res, { maxMs: m.notAgain !== undefined ? 1200 : 10_000 });
        if (m.events !== undefined) expect(read.events.length, say).toBe(m.events);
        if (m.ended !== undefined) expect(read.ended, say).toBe(m.ended);
        if (m.notAgain !== undefined) expect(read.events.map((e) => e.id), say).not.toContain(filled(m.notAgain));
      } else if (!isJson) await res.body?.cancel();
      if (m.record) holds(answer, m.record);
      if (m.answer !== undefined) expect(answer, say).toMatchObject(filled(m.answer) as object);
      for (const [name, where] of Object.entries(r.keep ?? {})) ctx[name] = at(answer, where);
      if (m.runs !== undefined) expect((answer as { runs: Run[] }).runs.length, say).toBe(m.runs);
      if (m.after !== undefined) {
        const ids = (answer as { runs: Run[] }).runs.map((x) => x.id);
        expect(ids.length, say).toBeGreaterThan(0);
        expect(ids, say).not.toContain(filled(m.after));
      }
      if (m.madeNothing) expect(rowsOf(), say).toBe(rows);
      if (m.storedName !== undefined) {
        const url = (answer as { file: { url: string } }).file.url;
        const rel = url.slice(v1.V1_FILES.length);
        const stored = db().prepare("SELECT name FROM assets WHERE rel_path IN (?, ?)").get(rel, rel.split("/").join("\\")) as { name: string } | undefined;
        expect(stored?.name, say).toBe(m.storedName);
      }
      if (m.made) {
        // What the request made: the rows this Fuobe stored for it say what it read.
        const id = (answer as { run: Run }).run.id;
        const ids = JSON.parse((db().prepare("SELECT generation_ids FROM linked_runs WHERE id = ?").get(id) as { generation_ids: string }).generation_ids) as string[];
        expect(ids.length, say).toBe(m.made.rows);
        for (const g of ids) {
          const row = db().prepare("SELECT feature, model_id, op, kind, prompt, request_json FROM generations WHERE id = ?").get(g) as { feature: string; model_id: string; op: string; kind: string; prompt: string; request_json: string };
          expect({ feature: row.feature, modelId: row.model_id, op: row.op, kind: row.kind, prompt: row.prompt }, say).toEqual({ feature: m.made.feature, modelId: m.made.modelId, op: m.made.op, kind: m.made.kind, prompt: m.made.prompt });
          if (m.made.request) expect(JSON.parse(row.request_json), say).toMatchObject(m.made.request);
        }
        // (One at a time: the account's runs at once have a limit of their own.)
        await done(id);
      }
      if (svc) {
        // The value went with the run as it was sent: what was set aside for the run is the price the value says.
        const price = ctx.$shown as { amount?: unknown; priceVersion?: unknown } | undefined;
        if (m.made) expect((svc.calls_of("/v1/reserve").at(-1)?.body as { shown?: unknown } | undefined)?.shown, say).toEqual({ amount: price?.amount, priceVersion: price?.priceVersion });
        serviceOff();
        ctx.$shown = undefined;
      }
      if (m.device) expect(apps.deviceForUserCode(String(ctx.$userCode))?.appName, say).toBe(m.device.appName);
      if (m.grant) {
        const grant = db().prepare("SELECT app_name, app_version, install_id FROM account_app_grants WHERE id = ?").get((answer as { grant_id: string }).grant_id) as { app_name: string; app_version: string; install_id: string };
        expect({ appName: grant.app_name, appVersion: grant.app_version, installId: grant.install_id }, say).toEqual(m.grant);
      }
    }
  });

  it("the answers of the two routes an app links through: their codes are as recorded, and times are in seconds", async () => {
    const values = record<Values>("values");
    const post = (route: { POST: (r: Request) => Promise<Response> }, path: string, body: unknown) => route.POST(appRequest(path, { body }));
    const got = new Map<string, number>();
    const refused = async (r: Response, code: string) => {
      expect(r.status, code).toBe(values.linkCodes[code]);
      const body = await json<Refusal>(r);
      holds(body, "link-error");
      expect(body.code).toBe(code);
      got.set(code, r.status);
    };
    const started = await post(routes.device, "/api/v1/link/device", { app_name: "An app" });
    const device = await json<{ device_code: string; user_code: string; expires_in: number; interval: number; verification_uri: string }>(started);
    holds(device, "link-device");
    expect(device.interval).toBeGreaterThanOrEqual(1);
    expect(device.interval).toBeLessThanOrEqual(60);
    expect(device.expires_in).toBeGreaterThan(60);
    expect(device.expires_in).toBeLessThanOrEqual(3600);
    expect(device.verification_uri).toMatch(/^http:\/\/localhost:3000\//);
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "device_code", device_code: device.device_code }), "pending");
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "device_code", device_code: device.device_code }), "slow_down");
    apps.decideDevice(apps.deviceForUserCode(device.user_code)!.id, accountId, false);
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "device_code", device_code: device.device_code }), "denied");
    const late = await json<{ device_code: string }>(await post(routes.device, "/api/v1/link/device", {}));
    db().prepare("UPDATE account_app_devices SET expires_at = ? WHERE state = 'pending'").run(Date.now() - 1000);
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "device_code", device_code: late.device_code }), "expired");
    await refused(await post(routes.token, "/api/v1/link/token", {}), "invalid_request");
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "authorization_code", code: "nope" }), "invalid_grant");
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "password" }), "unsupported_grant_type");
    await refused(await post(routes.token, "/api/v1/link/token", { grant_type: "refresh_token", refresh_token: "nope" }), "sign-in-again");
    await refused(await post(routes.revoke, "/api/v1/link/revoke", {}), "invalid_request");
    const fresh = await linkApp(auth.createAccount("contract-tokens@example.com", "long enough").id);
    const tokens = await json<{ expires_in: number; refresh_expires_in: number }>(await post(routes.token, "/api/v1/link/token", { grant_type: "refresh_token", refresh_token: fresh.refreshToken }));
    holds(tokens, "link-tokens");
    expect(tokens.expires_in).toBeGreaterThan(60);
    expect(tokens.expires_in).toBeLessThanOrEqual(24 * 3600);
    expect(tokens.refresh_expires_in).toBeGreaterThan(tokens.expires_in);
    let last = await post(routes.device, "/api/v1/link/device", {});
    for (let i = 0; i < 120 && last.status !== 429; i++) last = await post(routes.device, "/api/v1/link/device", {});
    expect(last.headers.get("retry-after")).toBeTruthy();
    await refused(last, "too-many");
    delete process.env.FUOBE_ACCOUNT_APPS;
    try {
      await refused(await post(routes.device, "/api/v1/link/device", {}), "not-here");
      await refused(await post(routes.token, "/api/v1/link/token", {}), "not-here");
      await refused(await post(routes.revoke, "/api/v1/link/revoke", { token: "x" }), "not-here");
    } finally {
      process.env.FUOBE_ACCOUNT_APPS = "1";
    }
    expect([...got.keys()].sort(), "A code of the routes an app links through that no answer here carried: this test must show one that does").toEqual(Object.keys(values.linkCodes).sort());
  });
});

describe("the whole record", () => {
  it("every record was held against an answer, and every optional field was seen in one", () => {
    const files = shapeFiles();
    expect(files.filter((f) => !used.has(f)), "A record no answer was held against: this test must answer it").toEqual([]);
    const never = files.flatMap((f) => optionals(record(f).shape, f)).filter((o) => !seen.has(o));
    expect(never, "A recorded optional field no answer here carried: this test must show one that does").toEqual([]);
  });

  it("every recorded code was answered by a route, with its recorded status", () => {
    expect([...answered].sort(), "A recorded code no route here answered: this test must show one that does").toEqual(Object.keys(record<Values>("values").codes).sort());
  });
});
