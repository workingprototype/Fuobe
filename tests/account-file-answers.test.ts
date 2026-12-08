import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startFakeComfy, TINY_PNG, type FakeComfy } from "./helpers/fake-comfy-runner";
import { tempDir } from "./helpers/temp-dir";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 30_000 });

/**
 * A file an account names that it can't use answers the same, whatever the file is (public sign-up): another account's
 * upload, the owner's file, a file held for its check and a name no file has give one answer, with the same status, the
 * same body and the same headers. Shown on the run route, its price check, the route for a result made in the browser,
 * a tool, the tool's price check, the clip header check and live edit's picture route, and on the reads a step makes.
 * Its own file still works.
 */
const dir = tempDir("fuobe-file-answers-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://owner-comfy.test:8188";
process.env.FUOBE_PUBLIC_SIGNUP = "1";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_ALLOW_PRIVATE_URLS;
delete process.env.FUOBE_HOSTED_RUNS;
delete process.env.FUOBE_MODERATION_URL;
globalThis.__fuobeTestDiskFree = 1e13;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.host === "owner-comfy.test:8188" && url.pathname === "/system_stats") return Response.json({ system: { comfyui_version: "owner", ram_total: 1 }, devices: [] });
  return new Response("not stubbed", { status: 599 });
}) as typeof fetch;

const auth = await import("@/server/auth");
const runRoute = await import("@/app/api/generations/route");
const localRoute = await import("@/app/api/generations/local/route");
const restoreRoute = await import("@/app/api/restore/route");
const estimateRoute = await import("@/app/api/restore/estimate/route");
const probeRoute = await import("@/app/api/media/probe/route");
const liveInputsRoute = await import("@/app/api/live/inputs/route");
const { saveFile, guardRef, readRef, localHead, storedMedia, RefError, GONE_MESSAGE } = await import("@/server/storage");
const { accountInputProblem } = await import("@/server/account-inputs");
const { fileRecord } = await import("@/server/account-library");
const { clearAccountLoras } = await import("@/server/account-loras");
const { runAsTenant } = await import("@/server/tenant");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");

const CLIP = fs.readFileSync(path.join(__dirname, "fixtures/shorts-12s.mp4"));
const FILES = { png: { data: TINY_PNG, contentType: "image/png" }, mp4: { data: CLIP, contentType: "video/mp4" } } as const;
type Kind = keyof typeof FILES;

let fake: FakeComfy;
let a = "";
let b = "";
let cookie = "";
beforeAll(async () => {
  fake = await startFakeComfy({ loras: [], delayMs: 60_000, output: "video" });
  globalThis.__fuobeTestGpuPort = fake.port;
  auth.setPassword("install password");
  a = auth.createAccount("answers-a@example.com", "long enough").id;
  b = auth.createAccount("answers-b@example.com", "long enough").id;
  auth.setAccountGpu(a, { url: fake.url });
  cookie = `${auth.SESSION_COOKIE}=${auth.createSession(a).value}`;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  globalThis.__fuobeTestGpuPort = undefined;
  globalThis.__fuobeTestDiskFree = undefined;
  await fake.close();
});
beforeEach(() => {
  resetRates();
  clearAccountLoras(a);
  // Each test starts with no runs going.
  db().prepare("UPDATE generations SET status = 'canceled' WHERE status IN ('queued', 'running')").run();
});

const save = (kind: Kind, accountId?: string) => saveFile({ ...FILES[kind], source: "upload", name: `file.${kind}`, ...(accountId && { accountId }) });
const held = (kind: Kind, accountId: string) => {
  const f = save(kind, accountId);
  db().prepare("UPDATE assets SET held = 1 WHERE id = ?").run(f.id);
  return f;
};
const own = (kind: Kind) => save(kind, a).url;

/** A name shaped as a stored file's (the same folder, length and ending), that no file has. */
function unstored(like: string): string {
  const name = like.replace(/^(.*\/)([^/.]+)(\.\w+)$/, (_m, folder: string, stem: string, ext: string) => `${folder}${stem.split("").reverse().join("")}${ext}`);
  expect(name).not.toBe(like);
  expect(fileRecord(name.slice("/api/files/".length))).toBeUndefined();
  return name;
}

/** The files account A can't use, each by what it is. Every one but the last is stored here. */
function notUsable(kind: Kind): [what: string, ref: string][] {
  const theirs = save(kind, b);
  const stored: [string, string][] = [
    ["another account's upload", theirs.url],
    ["the owner's file", save(kind).url],
    ["another account's file held for its check", held(kind, b).url],
    ["its own file held for its check", held(kind, a).url],
  ];
  for (const [what, ref] of stored) expect(fileRecord(ref.slice("/api/files/".length)), what).toBeDefined();
  return [...stored, ["a name no file has", unstored(theirs.url)]];
}

function post(url: string, body: unknown): Request {
  const text = JSON.stringify(body);
  return new Request(`http://localhost:3000${url}`, { method: "POST", headers: { cookie, host: "localhost:3000", "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text });
}

/** Everything of an answer a caller can read: its status, every header and its body, byte for byte. */
async function answer(res: Response) {
  return { status: res.status, headers: [...res.headers.entries()].sort(([x], [y]) => x.localeCompare(y)), body: Buffer.from(await res.arrayBuffer()).toString("base64") };
}
const words = (a0: { body: string }) => JSON.parse(Buffer.from(a0.body, "base64").toString("utf8")) as Record<string, unknown>;

/** Send each file A can't use, and give the one answer they all got. */
async function oneAnswer(kind: Kind, send: (ref: string) => Promise<Response>) {
  const cases = notUsable(kind);
  const answers: Awaited<ReturnType<typeof answer>>[] = [];
  for (const [, ref] of cases) answers.push(await answer(await send(ref)));
  cases.forEach(([what], i) => expect(answers[i], what).toEqual(answers[0]));
  return answers[0];
}

const motion = (images: string[], extra: Record<string, unknown> = {}) => ({ feature: "video", modelId: "fuobe-dop", presetId: "motion-zoom-in", prompt: "a slow push", inputs: { images }, ...extra });
const grade = (output: string, images: string[] = []) => ({
  feature: "grade",
  modelId: "local-color-grade",
  op: "grade",
  prompt: "Warm film",
  inputs: images.length ? { images } : {},
  params: { extra: { grade: { contrast: 0.1 } } },
  output: { url: output, kind: "image", contentType: "image/png" },
});
const source = (url: string) => ({ url, name: "old.mp4", duration: 12, fps: 16, width: 72, height: 128, hasAudio: true });
const runs = () => db().prepare("SELECT COUNT(*) FROM generations").pluck().get() as number;

/** Send a run; a LoRA its ComfyUI lacks is put there (the 409 names it), then it is sent again. */
async function start(send: () => Promise<Response>): Promise<Response> {
  let r = await send();
  if (r.status === 409) {
    const j = (await r.clone().json()) as { code: string; fix?: { items: { file: string }[] } };
    if (j.code === "comfy_missing_model" && j.fix) {
      fake.opts.loras = [...(fake.opts.loras ?? []), ...j.fix.items.map((i) => i.file)];
      clearAccountLoras(a);
      r = await send();
    }
  }
  return r;
}

describe("a file an account can't use gets one answer", () => {
  it("on the run route, as an input and as a file in the settings", async () => {
    const n = runs();
    const run = (body: unknown) => runRoute.POST(post("/api/generations", body));
    const input = await oneAnswer("png", (ref) => run(motion([ref])));
    expect(input.status).toBe(404);
    expect(words(input)).toEqual({ error: GONE_MESSAGE, code: "input-gone" });
    const mine = own("png");
    const setting = await oneAnswer("png", (ref) => run(motion([mine], { params: { extra: { audio2: ref } } })));
    expect(setting).toEqual(input);
    expect(runs()).toBe(n);
    // Its own file runs.
    const ok = await start(() => run(motion([own("png")])));
    expect(ok.status, await ok.clone().text()).toBe(201);
  });

  it("on the run route's price check", async () => {
    const check = (ref: string) => runRoute.POST(post("/api/generations?preview=1", motion([ref])));
    const n = runs();
    const priced = await oneAnswer("png", check);
    expect(runs()).toBe(n);
    // Its own file is priced.
    const ok = await check(own("png"));
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(priced.status).toBe(200);
  });

  it("on the route for a result made in the browser, as its picture and as the result itself", async () => {
    const n = runs();
    const mine = own("png");
    const input = await oneAnswer("png", (ref) => localRoute.POST(post("/api/generations/local", grade(mine, [ref]))));
    expect(input.status).toBe(403);
    expect(words(input)).toEqual({ error: "We can't find that.", code: "input-gone" });
    const result = await oneAnswer("png", (ref) => localRoute.POST(post("/api/generations/local", grade(ref))));
    expect(result.status).toBe(403);
    expect(words(result)).toEqual({ error: "We can't find that." });
    expect(runs()).toBe(n);
    // Its own result from its own picture is recorded.
    const ok = await localRoute.POST(post("/api/generations/local", grade(own("png"), [own("png")])));
    expect(ok.status, await ok.clone().text()).toBe(201);
  });

  it("on a tool, on the tool's price check and on the clip header check", async () => {
    const n = runs();
    const tool = (ref: string) => restoreRoute.POST(post("/api/restore", { engine: "open", source: source(ref) }));
    const refused = await oneAnswer("mp4", tool);
    expect(refused.status).toBe(404);
    expect(words(refused)).toEqual({ error: GONE_MESSAGE, code: "input-gone" });
    const estimate = (ref: string) => estimateRoute.POST(post("/api/restore/estimate", { engine: "open", source: source(ref) }));
    await oneAnswer("mp4", estimate);
    const probe = (ref: string) => probeRoute.POST(post("/api/media/probe", { url: ref }));
    const probed = await oneAnswer("mp4", probe);
    expect(probed.status).toBe(404);
    expect(runs()).toBe(n);
    // Its own clip is read, priced and restored.
    const mine = own("mp4");
    expect((await probe(mine)).status).toBe(200);
    expect((await estimate(mine)).status).toBe(200);
    const ok = await start(() => tool(mine));
    expect(ok.status, await ok.clone().text()).toBe(201);
  });

  it("on live edit's picture route", async () => {
    const picture = (ref: string) => liveInputsRoute.POST(post("/api/live/inputs", { sessionId: "no-session", file: ref }));
    const refused = await oneAnswer("png", picture);
    expect(refused.status).toBe(404);
    expect(words(refused)).toEqual({ error: GONE_MESSAGE });
    // Its own picture is read: the answer is about the session, which this test has none of.
    const mine = await picture(own("png"));
    expect(mine.status, await mine.clone().text()).toBe(410);
  });
});

describe("the checks every route rests on give one answer", () => {
  /** What a check says of a file: its result, or what it threw. */
  const said = async (fn: () => unknown) => {
    try {
      return { result: await fn() };
    } catch (e) {
      return { threw: e instanceof RefError ? "RefError" : (e as Error).constructor.name, status: (e as { status?: number }).status, message: (e as Error).message };
    }
  };
  const checks: [string, (ref: string) => unknown][] = [
    ["accountInputProblem", (ref) => accountInputProblem({ inputs: { images: [ref] } }, a)],
    ["guardRef", (ref) => runAsTenant({ kind: "account", id: a }, () => guardRef(ref))],
    ["readRef", (ref) => runAsTenant({ kind: "account", id: a }, () => readRef(ref))],
    ["localHead", (ref) => runAsTenant({ kind: "account", id: a }, () => localHead(ref))],
    ["storedMedia", (ref) => runAsTenant({ kind: "account", id: a }, () => storedMedia(ref))],
    ["guardRef, for a guest", (ref) => runAsTenant({ kind: "guest" }, () => guardRef(ref))],
    ["readRef, for a guest", (ref) => runAsTenant({ kind: "guest" }, () => readRef(ref))],
    ["localHead, for a guest", (ref) => runAsTenant({ kind: "guest" }, () => localHead(ref))],
  ];

  it("for a stored file's address", async () => {
    for (const kind of ["png", "mp4"] as const) {
      const cases = notUsable(kind);
      for (const [name, check] of checks) {
        const first = await said(() => check(cases[0][1]));
        for (const [what, ref] of cases) expect(await said(() => check(ref)), `${name}: ${what}`).toEqual(first);
      }
    }
  });

  it("says the file isn't here, in the words a file that has expired gets", async () => {
    const [[, theirs]] = notUsable("png");
    expect(accountInputProblem({ inputs: { images: [theirs] } }, a)).toEqual({ status: 404, code: "input-gone", error: GONE_MESSAGE });
    for (const who of [{ kind: "account", id: a }, { kind: "guest" }] as const) {
      expect(await said(() => runAsTenant(who, () => guardRef(theirs))), who.kind).toEqual({ threw: "RefError", status: 404, message: GONE_MESSAGE });
      expect(await said(() => runAsTenant(who, () => readRef(theirs))), who.kind).toEqual({ threw: "RefError", status: 404, message: GONE_MESSAGE });
    }
  });

  it("for an asset id", async () => {
    const ids = [save("png", b).id, save("png").id, held("png", b).id, "noSuchAsset0123"];
    for (const [name, check] of checks.filter(([n]) => /guardRef|readRef|localHead/.test(n))) {
      const first = await said(() => check(ids[0]));
      for (const id of ids) expect(await said(() => check(id)), `${name}: ${id}`).toEqual(first);
    }
    expect(await said(() => runAsTenant({ kind: "account", id: a }, () => guardRef(ids[0])))).toEqual({ threw: "RefError", status: 404, message: GONE_MESSAGE });
  });

  it("and reads its own file", async () => {
    const mine = save("png", a);
    expect(accountInputProblem({ inputs: { images: [mine.url] } }, a)).toBeNull();
    await runAsTenant({ kind: "account", id: a }, async () => {
      expect(() => guardRef(mine.url)).not.toThrow();
      expect(() => guardRef(mine.id)).not.toThrow();
      expect((await readRef(mine.url)).data.equals(TINY_PNG)).toBe(true);
      expect(localHead(mine.url)?.equals(TINY_PNG)).toBe(true);
    });
  });
});
