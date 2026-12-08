import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Generation } from "@/lib/catalog/types";
import type { V1CatalogModel } from "@/lib/link-v1";
import { listenOnFreePort } from "./helpers/fake-billing";
import { startFakeComfy, TINY_PNG, type FakeComfy } from "./helpers/fake-comfy-runner";
import { appRequest, linkApp, params, readEvents, until } from "./helpers/link-v1";
import { tempDir } from "./helpers/temp-dir";

/**
 * The contract of the linked apps' API. Apps that were built against `/api/v1/` keep working for years, so the API only
 * grows: every route, every code and every field an answer has is recorded under tests/contract/v1, and this test holds
 * the real answers against the record, both ways.
 *
 * - An answer with a field that isn't recorded fails: add the field to the record, as a new optional line.
 * - A recorded field that is no longer answered, or answers another type, fails: keep it. A recorded line is never
 *   changed or removed; a new need is a new optional field or a new route.
 *
 * A recorded shape says each field's type (`string`, `number`, `boolean`, `null`, joined with `|`), a list as `[shape]`,
 * another record as `$name`, and a field that may be absent with a name that ends in `?`.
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
const { resetRates } = await import("@/server/rate");
const v1 = await import("@/lib/link-v1");
const server = await import("@/server/link-v1");
const routes = {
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

/** Hold an answer against its record. */
function holds(value: unknown, name: string): void {
  used.add(name);
  expect(problems(value, record(name).shape, name)).toEqual([]);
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

let token = "";
let other = "";
beforeAll(async () => {
  auth.setPassword("install password");
  token = (await linkApp(auth.createAccount("contract@example.com", "long enough").id)).accessToken;
  other = (await linkApp(auth.createAccount("contract-2@example.com", "long enough").id)).accessToken;
});
afterAll(async () => {
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE"]) delete process.env[k];
  await comfy.close();
});
beforeEach(() => {
  resetRates();
  comfy.opts.delayMs = 0;
});

const app = (o: Parameters<typeof appRequest>[1] = {}) => ({ bearer: token, ...o });
const start = (body: Record<string, unknown> = {}, o = app()) => routes.runs.POST(appRequest("/api/v1/runs", { ...o, body: { ...IMAGE, requestId: rid(), ...body } }));
const read = (id: string, o = app()) => routes.run.GET(appRequest(`/api/v1/runs/${id}`, o), params({ id }));
const fileOf = (url: string, o = app()) => routes.files.GET(appRequest(url, o), params({ ref: url.slice(v1.V1_FILES.length).split("/") }));
const done = (id: string) => until(async () => { const run = (await json<{ run: Run }>(await read(id))).run; return v1.finalState(run.state) ? run : null; });

describe("the record itself", () => {
  it("says to add, never to change: a new field, a field that left and a field of another type each fail with their own words", () => {
    const load = () => ({ id: "string" }) as Shape;
    const was: Shape = { id: "string", "note?": "string", items: ["$item"] };
    expect(problems({ id: "a", items: [{ id: "b" }] }, was, "x", "", load)).toEqual([]);
    expect(problems({ id: "a", items: [], extra: 1 }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: extra is new\. \/api\/v1\/ only grows: add "extra\?" to the recorded shape/)]);
    expect(problems({ items: [] }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: id is recorded and no longer answered\. A recorded field is never removed or renamed/)]);
    expect(problems({ id: 7, items: [] }, was, "x", "", load)).toEqual([expect.stringMatching(/^x\.json: id is recorded as string and is now number\. A recorded field never changes its type/)]);
    expect(problems({ id: "a", items: [{ id: "b", more: true }] }, was, "x", "", load)).toEqual([expect.stringMatching(/^item\.json: more is new\./)]);
    expect(problems({ id: "a", items: {} }, was, "x", "", load)).toEqual([expect.stringMatching(/items is recorded as a list and is now object/)]);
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
    expect(found.filter((r) => !recorded.includes(r)), "A new route: add it to tests/contract/v1/routes.json, and record its answer beside it. Change no line that is there").toEqual([]);
  });

  it("every recorded route but the two an app links through has a recorded answer", () => {
    const answers = fs.readdirSync(RECORD).filter((f) => f.endsWith(".json") && !["routes.json", "values.json"].includes(f)).flatMap((f) => record(f.replace(/\.json$/, "")).from);
    for (const route of record<{ routes: string[] }>("routes").routes) {
      if (route.includes("/link/")) continue;
      expect(answers.some((a) => a.startsWith(route)), `${route} has no recorded answer: add one under tests/contract/v1`).toBe(true);
    }
  });

  it("the codes, their statuses, the states and the versions are as recorded, and none has left", () => {
    const values = record<{ api: string[]; codes: Record<string, number>; headers: Record<string, string[]>; states: string[]; lastStates: string[]; needs: string[]; requestId: string; files: string }>("values");
    const ADD = "A new value: add it to tests/contract/v1/values.json. A recorded one is never changed or removed";
    for (const [code, status] of Object.entries(values.codes)) {
      expect(v1.V1_CODES, `${code} is recorded: keep it`).toContain(code);
      expect(v1.V1_STATUS[code as keyof typeof v1.V1_STATUS], `${code} is recorded with ${status}: keep it`).toBe(status);
      const r = server.v1Error(code as (typeof v1.V1_CODES)[number]);
      expect(r.status).toBe(status);
      for (const h of values.headers[code] ?? []) expect(r.headers.get(h), `${code} sends ${h}`).toBeTruthy();
    }
    expect([...v1.V1_CODES].filter((c) => !(c in values.codes)), ADD).toEqual([]);
    for (const s of values.states) expect(v1.V1_STATES, `${s} is recorded: keep it`).toContain(s);
    expect([...v1.V1_STATES].filter((s) => !values.states.includes(s)), ADD).toEqual([]);
    expect(v1.V1_STATES.filter((s) => v1.finalState(s))).toEqual(values.lastStates);
    for (const a of values.api) expect(v1.API_VERSIONS, `${a} is recorded: keep it`).toContain(a);
    expect([...v1.API_VERSIONS].filter((a) => !values.api.includes(a)), ADD).toEqual([]);
    expect(v1.REQUEST_ID.source).toBe(values.requestId);
    expect(v1.V1_FILES).toBe(values.files);
  });
});

describe("every answer is as recorded", () => {
  let run: Run;
  let end: Run;

  it("the site, the account and the catalog", async () => {
    const site = await routes.site.GET(appRequest("/api/v1/site"));
    expect(site.status).toBe(200);
    holds(await site.json(), "site");
    const account = await routes.account.GET(appRequest("/api/v1/account", app()));
    expect(account.status).toBe(200);
    holds(await account.json(), "account");
    const catalog = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    expect(catalog.status).toBe(200);
    expect(catalog.headers.get("etag")).toBeTruthy();
    const body = await json<import("@/lib/link-v1").V1Catalog>(catalog);
    holds(body, "catalog");
    const values = record<{ needs: string[] }>("values");
    for (const item of [...body.models, ...body.apps, ...body.options]) if (item.needs) expect(values.needs).toContain(item.needs.kind);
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
    } finally {
      process.env.FUOBE_HOSTED_RUNS = "1";
      globalThis.__fuobeLinkCatalogs?.clear();
    }
  });

  it("a file sent, and a check of the files the account has", async () => {
    const bytes = new Uint8Array(Buffer.concat([TINY_PNG, crypto.randomBytes(8)]));
    const sent = await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes, headers: { "content-type": "image/png", "x-file-name": "picture.png" } })));
    expect(sent.status).toBe(201);
    const upload = await json<{ file: { url: string } }>(sent);
    holds(upload, "upload");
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
    expect(record<{ states: string[] }>("values").states).toContain(run.state);
    const again = await start({ requestId });
    expect(again.status).toBe(200);
    holds(await again.json(), "run-answer");
    end = (await done(run.id))!;
    holds({ run: end }, "run-answer");
    expect(end.outputs.length).toBe(1);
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
    const cases: [Generation[], { continueUrl?: string }][] = [
      [[row({ queue: { place: 3, etaSeconds: 40 } })], {}],
      [[row({ queue: { place: 1, etaSeconds: null, unknown: true } })], {}],
      [[row({ queue: { place: 1, etaSeconds: null, held: "service" } })], { continueUrl: "https://example.com/step" }],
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
      // Nothing of a run says what it costs, how much of anything is left, or why it waits.
      expect(JSON.stringify(made)).not.toMatch(/charged|held|service|reason/i);
      return made;
    });
    expect(states.map((r) => r.state)).toEqual(["waiting", "waiting", "waiting", "working", "did-not-finish", "stopped", "done"]);
    expect(states[0].line).toEqual({ place: 3, waitSeconds: 40 });
    expect(states[1].line).toEqual({ place: 1, waitSeconds: null });
    expect(states[2]).toMatchObject({ continueUrl: "https://example.com/step" });
    expect(states[2].line).toBeUndefined();
    expect(states[3]).toMatchObject({ progress: 0.4, preview: `/api/v1/runs/${ref.id}/preview?n=0&at=12` });
    expect(states[4].error).toBe("This run couldn't finish.");
    expect(states[6].outputs).toEqual([
      { url: "/api/v1/files/generations/a.mp4", kind: "video", contentType: "video/mp4", width: 1280, height: 720, poster: "/api/v1/files/generations/a.jpg" },
      { url: "/api/v1/files/generations/a.txt", kind: "text", contentType: "text/plain", text: "words" },
    ]);
    // An address is only given while the run waits.
    expect(v1.v1Run(ref, [row({ status: "succeeded" })], { continueUrl: "https://example.com/step" })!.continueUrl).toBeUndefined();
    expect(v1.v1Run(ref, [], {})).toBeNull();
    // Several rows are one run: working while any of them works, done when any made a result.
    expect(v1.v1Run(ref, [row({ status: "succeeded" }), row({ id: "g2" })], {})!.state).toBe("working");
    expect(v1.v1Run(ref, [row({ status: "succeeded" }), row({ id: "g2", status: "failed", error: "x" })], {})!.state).toBe("done");
    expect(v1.v1Run(ref, [row({ status: "canceled" }), row({ id: "g2", status: "failed", error: "No." })], {})).toMatchObject({ state: "did-not-finish", error: "No." });
  });

  it("every refusal: one shape, a recorded code, and that code's status", async () => {
    const values = record<{ codes: Record<string, number> }>("values");
    const got = new Map<string, number>();
    const refused = async (r: Response, code: string, status = values.codes[code]) => {
      expect(r.status, code).toBe(status);
      const body = await json<Refusal>(r);
      holds(body, "error");
      expect(body.code).toBe(code);
      expect(body.error).toBeTruthy();
      got.set(code, r.status);
    };
    await refused(await routes.account.GET(appRequest("/api/v1/account")), "sign-in-again");
    await refused(await read("0".repeat(20)), "not-found");
    await refused(await read(run.id, { bearer: other }), "not-found");
    await refused(await start({ requestId: "short" }), "invalid");
    await refused(await start({ modelId: "a-model-from-next-year" }), "update-app");
    await refused(await start({ loras: [{ file: "x.safetensors", url: "https://huggingface.co/x/x.safetensors" }] }), "not-here");
    await refused(await start({ inputs: { images: [end.outputs[0].url] } }, { bearer: other }), "upload-again");
    await refused(await start({ pad: "y".repeat(2 * 1024 * 1024) }), "too-big");
    await refused(await routes.uploads.POST(appRequest("/api/v1/uploads", app({ bytes: new Uint8Array(TINY_PNG), headers: { "content-type": "image/png", origin: "http://elsewhere.example" } }))), "declined");
    let last = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    for (let i = 0; i < 61 && last.status !== 429; i++) last = await routes.catalog.GET(appRequest("/api/v1/catalog", app()));
    expect(last.headers.get("retry-after")).toBeTruthy();
    await refused(last, "too-many");
    await refused(await server.v1Safe(() => { throw new Error("anything at all"); }), "try-later");
    // Off, every route is a 404 with the code an app reads as "not here".
    delete process.env.FUOBE_ACCOUNT_APPS;
    try {
      await refused(await routes.site.GET(appRequest("/api/v1/site")), "not-here", 404);
      await refused(await read(run.id), "not-here", 404);
    } finally {
      process.env.FUOBE_ACCOUNT_APPS = "1";
    }
    // Every recorded code was answered here by a route.
    expect([...got.keys()].sort()).toEqual(Object.keys(values.codes).sort());
  });

  it("every record was held against an answer, and every optional field was seen in one", () => {
    const files = fs.readdirSync(RECORD).filter((f) => f.endsWith(".json") && !["routes.json", "values.json"].includes(f)).map((f) => f.replace(/\.json$/, ""));
    expect(files.filter((f) => !used.has(f)), "A record no answer was held against: this test must answer it").toEqual([]);
    const never = files.flatMap((f) => optionals(record(f).shape, f)).filter((o) => !seen.has(o));
    expect(never, "A recorded optional field no answer here carried: this test must show one that does").toEqual([]);
  });
});
