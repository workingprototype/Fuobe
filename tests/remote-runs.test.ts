import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerationRequest } from "@/lib/catalog/types";
import { listenOnFreePort } from "./helpers/fake-billing";
import { startFakeComfy, TINY_PNG, type FakeComfy } from "./helpers/fake-comfy-runner";
import { startLinkedHost, type HostCall, type LinkedHost } from "./helpers/linked-host";
import { tempDir } from "./helpers/temp-dir";

/**
 * A run on a linked Fuobe, from the side that asks for it: the row made here first, the files it needs sent once, the
 * run asked for under one id however often it is tried, followed until its results are in this install's library, and
 * what happens when the other side doesn't answer, restarts, ends the link, wants a newer app or answers with a card.
 * The other Fuobe is this process's own linked apps' API behind a small server (tests/helpers/linked-host.ts), with
 * hosted runs on and a stand-in ComfyUI.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
// The Fuobe these tests link to is this same process (tests/helpers/linked-host.ts), so the rule that an install others
// run on links to none is set aside here. Its own tests: tests/remote-off.test.ts.
vi.mock("@/server/serves-others", () => ({ servesOthers: () => false }));
vi.setConfig({ testTimeout: 90_000 });

process.env.FUOBE_DATA_DIR = tempDir("fuobe-remote-runs-");
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
process.env.FUOBE_HOSTED_RUNS = "1";
process.env.FUOBE_HOSTED_FREE = "1";
process.env.FUOBE_PLACE_NAME = "Ana's render box";
for (const k of ["FUOBE_PASSWORD", "FUOBE_BILLING_URL", "FUOBE_BILLING_TOKEN", "FUOBE_MODERATION_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS", "PORT"]) delete process.env[k];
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
const { getGeneration, cancelGeneration, asAccount } = await import("@/server/generations");
const storage = await import("@/server/storage");
const link = await import("@/server/remote-link");
const place = await import("@/server/remote-place");
const runs = await import("@/server/remote-runs");
const { scratchDir } = await import("@/server/file-store");
const { accountTotalBytes, filesFullMessage } = await import("@/server/account-files");
const { MOVE_ASKS_MS, remoteMoved } = await import("@/server/remote-run-view");
const { REMOTE_WORDS, notLinkedNow, requestIdFor, resultTooLarge } = await import("@/lib/remote-place");
const { OWNER, remoteDb } = link;

const IMAGE: GenerationRequest = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" } as GenerationRequest;
let host: LinkedHost;
let HOST = "";
let accountId = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Sign in to the linked Fuobe: the owner as Ana there, an account of this install as `as` (one link per account there and install). */
async function signIn(who: string = OWNER, as = accountId) {
  const code = await link.startCode(who, HOST);
  if ("refused" in code) throw new Error("no code");
  apps.decideDevice(apps.deviceForUserCode(code.code)!.id, as, true);
  expect(await link.pollCode(who, HOST, Date.now() + 60_000)).toBe("linked");
}

beforeAll(async () => {
  host = await startLinkedHost();
  HOST = host.url;
  process.env.FUOBE_REMOTE_URL = HOST;
  auth.setPassword("install password");
  accountId = auth.createAccount("ana@example.com", "long enough").id;
  await signIn();
  await link.readRemoteSite(HOST, { fresh: true });
});
afterAll(async () => {
  process.env.FUOBE_REMOTE_URL = "";
  globalThis.__fuobeTestDiskFree = undefined;
  for (const k of ["FUOBE_PUBLIC_SIGNUP", "FUOBE_ACCOUNT_APPS", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_PLACE_NAME"]) delete process.env[k];
  await host.close();
  await comfy.close();
});
beforeEach(async () => {
  resetRates();
  host.reset();
  comfy.opts.delayMs = 0;
  if (link.linkView(OWNER, HOST).state !== "linked") await signIn();
});

type RunRow = { state: string; run_id: string | null; request_id: string; tries: number; next_at: number; held_json: string | null };
const rowOf = (id: string) => remoteDb().prepare("SELECT * FROM remote_runs WHERE id = ?").get(id) as RunRow | undefined;
const posts = () => host.callsOf("POST", "/api/v1/runs");
const final = (s: string | undefined) => s === "succeeded" || s === "failed" || s === "canceled";
/** Step the run, as its follower does, until it has ended here. */
async function follow(id: string, maxMs = 30_000) {
  const end = Date.now() + maxMs;
  while (!final(getGeneration(id)?.status) && Date.now() < end) {
    await runs.stepRun(id);
    await sleep(40);
  }
  return getGeneration(id)!;
}
/** How many runs the linked Fuobe has for the account. */
const hostRuns = async () => ((await (await link.remoteCall(OWNER, HOST, "/api/v1/runs?count=100")).json()) as { runs: { requestId?: string }[] }).runs;
const start = (o: Partial<Parameters<typeof runs.startRemoteRun>[0]> = {}) => runs.startRemoteRun({ who: OWNER, host: HOST, request: { ...IMAGE, prompt: `a lighthouse ${crypto.randomUUID()}` } as GenerationRequest, ...o });

describe("a run on the linked Fuobe", () => {
  it("is made here first, asked for once, followed, and its results land in this install's library", async () => {
    const started = await start();
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    const id = started.item.id;
    expect(started.item).toMatchObject({ provider: "remote", place: "pool", engine: "open" });
    expect(["queued", "running", "succeeded"]).toContain(started.item.status);
    expect(rowOf(id)).toMatchObject({ request_id: requestIdFor(id) });
    const done = await follow(id);
    expect(done.status).toBe("succeeded");
    expect(done.outputs).toHaveLength(1);
    // A file of this install's own: read from its own storage, listed in its library.
    expect(done.outputs[0].url).toMatch(/^\/api\/files\/outputs\//);
    const file = await storage.readRef(done.outputs[0].url);
    expect(file.data.subarray(1, 4).toString()).toBe("PNG");
    expect(storage.listAssets({ source: "generation" }).some((a) => a.url === done.outputs[0].url)).toBe(true);
    expect(posts()).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ state: "ended" });
    // What was sent is the run as asked: no graph, no planned job, nothing of this install's own bookkeeping.
    const sent = posts()[0].body as Record<string, unknown>;
    expect(sent).toMatchObject({ feature: "image", modelId: "oss-z-image-turbo", requestId: requestIdFor(id) });
    expect(Object.keys(sent).sort()).toEqual(["feature", "modelId", "prompt", "requestId"]);
  });

  it("a run whose answer was lost is asked for again under the same id, and is made once", async () => {
    const before = (await hostRuns()).length;
    let lost = 0;
    host.loseAnswer = (c) => c.method === "POST" && c.path === "/api/v1/runs" && lost++ === 0;
    const started = await start();
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    const id = started.item.id;
    // It waits here, and says so.
    expect(rowOf(id)).toMatchObject({ state: "new", run_id: null, tries: 1 });
    expect(JSON.stringify(getGeneration(id))).toContain("Reconnecting to Ana's render box");
    const done = await follow(id);
    expect(done.status).toBe("succeeded");
    const ids = posts().map((c) => (c.body as { requestId: string }).requestId);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids)).toEqual(new Set([requestIdFor(id)]));
    const after = await hostRuns();
    expect(after.length).toBe(before + 1);
    expect(after.filter((r) => r.requestId === requestIdFor(id))).toHaveLength(1);
  });

  it("the value the last check gave goes with the run as it is, on every try", async () => {
    const shown = { any: ["thing", 7], kept: { as: "it is" } };
    let lost = 0;
    host.loseAnswer = (c) => c.method === "POST" && c.path === "/api/v1/runs" && lost++ === 0;
    const seen: unknown[] = [];
    host.answer = (c) => {
      if (c.method === "POST" && c.path === "/api/v1/runs") seen.push((c.body as { shown?: unknown }).shown);
      return undefined;
    };
    const started = await start({ shown });
    if (started.kind !== "made") throw new Error("not made");
    await follow(started.item.id);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const s of seen) expect(s).toEqual(shown);
  });

  it("Cancel here stops it there too", async () => {
    comfy.opts.delayMs = 4000;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    await cancelGeneration(id);
    expect(getGeneration(id)?.status).toBe("canceled");
    await runs.stepRun(id);
    expect(host.callsOf("POST", /^\/api\/v1\/runs\/[a-f0-9]{20}\/cancel$/)).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ state: "ended" });
  });

  it("Cancel before the first answer came back: the run is found there by its id and stopped, so nothing goes on", async () => {
    comfy.opts.delayMs = 6000;
    let lost = 0;
    host.loseAnswer = (c) => c.method === "POST" && c.path === "/api/v1/runs" && lost++ === 0;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    // The run was made there; here the row still waits for its answer.
    expect(rowOf(id)).toMatchObject({ state: "new", run_id: null, tries: 1 });
    const there = (await hostRuns()).find((r) => r.requestId === requestIdFor(id)) as { id: string } | undefined;
    expect(there?.id).toMatch(/^[a-f0-9]{20}$/);
    await cancelGeneration(id);
    // The list can't be read for a moment: the row stays, and nothing is sent again.
    host.answer = (c) => (c.method === "GET" && c.path.split("?")[0] === "/api/v1/runs" ? { status: 503, body: { error: "Try again in a little while.", code: "try-later" } } : undefined);
    expect(await runs.stepRun(id)).toEqual({ kind: "waits" });
    expect(rowOf(id)).toMatchObject({ state: "new", run_id: null });
    host.answer = null;
    expect(await runs.stepRun(id)).toEqual({ kind: "ended" });
    expect(host.callsOf("POST", `/api/v1/runs/${there!.id}/cancel`)).toHaveLength(1);
    expect(posts()).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ state: "ended", run_id: there!.id });
    const read = (await (await link.remoteCall(OWNER, HOST, `/api/v1/runs/${there!.id}`)).json()) as { run: { state: string } };
    expect(read.run.state).toBe("stopped");
  });
});

describe("when the linked Fuobe isn't answering", () => {
  it("the run waits, saying so, and is tried again after 2 s, 4 s, 8 s", async () => {
    host.down = true;
    const started = await start({ inlineMs: 10_000 });
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    const id = started.item.id;
    expect(getGeneration(id)?.status).toBe("queued");
    expect(JSON.stringify(getGeneration(id))).toContain("Reconnecting to Ana's render box");
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const at = Date.now();
      if (i) expect(await runs.stepRun(id)).toEqual({ kind: "waits" });
      waits.push(rowOf(id)!.next_at - at);
      expect(rowOf(id)!.tries).toBe(i + 1);
    }
    for (const [i, ms] of [2000, 4000, 8000].entries()) {
      expect(waits[i]).toBeGreaterThan(ms - 1500);
      expect(waits[i]).toBeLessThanOrEqual(ms + 200);
    }
    expect(place.remoteAway(HOST)).toBe(true);
    // It is back: the run goes on from where it was.
    host.down = false;
    const done = await follow(id);
    expect(done.status).toBe("succeeded");
    expect(place.remoteAway(HOST)).toBe(false);
    expect(posts()).toHaveLength(1);
  });

  it("an answer to try later is waited out for as long as it says", async () => {
    host.answer = (c) => (c.method === "POST" && c.path === "/api/v1/runs" ? { status: 503, body: { error: "Try again in a little while.", code: "try-later" }, headers: { "retry-after": "300" } } : undefined);
    const at = Date.now();
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    expect(getGeneration(id)?.status).toBe("queued");
    expect(rowOf(id)!.next_at - at).toBeGreaterThan(290_000);
    expect(rowOf(id)!.next_at - at).toBeLessThan(310_000);
    host.answer = null;
    expect((await follow(id)).status).toBe("succeeded");
  });

  it("a run that was going is read again once it is back, and keeps its place", async () => {
    comfy.opts.delayMs = 1500;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    expect(rowOf(id)).toMatchObject({ state: "going" });
    host.down = true;
    expect(await runs.stepRun(id)).toEqual({ kind: "waits" });
    expect(["queued", "running"]).toContain(getGeneration(id)?.status);
    host.down = false;
    expect((await follow(id)).status).toBe("succeeded");
    expect(posts()).toHaveLength(1);
  });
});

describe("after a restart of this install", () => {
  it("a run whose request reached the linked Fuobe is found in its list by the id it was asked with", async () => {
    comfy.opts.delayMs = 800;
    let lost = 0;
    host.loseAnswer = (c) => c.method === "POST" && c.path === "/api/v1/runs" && lost++ === 0;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    expect(rowOf(id)).toMatchObject({ state: "new", run_id: null });
    host.reset();
    // The server starts again: nothing in memory, the rows as they were.
    globalThis.__fuobeRemoteSteps = undefined;
    await runs.resumeRemoteRuns();
    expect(host.callsOf("GET", "/api/v1/runs").length).toBeGreaterThanOrEqual(1);
    expect(rowOf(id)).toMatchObject({ state: "going" });
    expect(rowOf(id)!.run_id).toMatch(/^[a-f0-9]{20}$/);
    expect((await follow(id)).status).toBe("succeeded");
    // Found, never asked for a second time.
    expect(posts()).toHaveLength(0);
  });

  it("asks nothing of anyone while no run is going", async () => {
    remoteDb().prepare("UPDATE remote_runs SET state = 'ended'").run();
    host.reset();
    await runs.resumeRemoteRuns();
    expect(host.calls).toHaveLength(0);
  });
});

describe("when the link is ended on the other side", () => {
  it("the run waits for a new sign-in, the draft's run stays, and it goes on once signed in", async () => {
    comfy.opts.delayMs = 1200;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    for (const g of apps.listGrants(accountId)) apps.revokeGrant(accountId, g.id);
    expect(await runs.stepRun(id)).toEqual({ kind: "sign-in" });
    expect(link.linkView(OWNER, HOST).state).toBe("again");
    expect(["queued", "running"]).toContain(getGeneration(id)?.status);
    expect(JSON.stringify(getGeneration(id))).toContain(REMOTE_WORDS.signInAgain);
    expect(rowOf(id)).toMatchObject({ state: "sign-in" });
    // Stepped again before the sign-in: it still waits, and nothing is asked.
    host.reset();
    expect(await runs.stepRun(id)).toEqual({ kind: "sign-in" });
    expect(host.calls).toHaveLength(0);
    await signIn();
    runs.resumeAfterSignIn(OWNER, HOST);
    const done = await follow(id);
    expect(done.status).toBe("succeeded");
    expect(posts()).toHaveLength(0);
  });

  it("a run pressed while the link waits for a sign-in is kept, and sent once signed in", async () => {
    for (const g of apps.listGrants(accountId)) apps.revokeGrant(accountId, g.id);
    await expect(link.remoteCall(OWNER, HOST, "/api/v1/account")).rejects.toMatchObject({ kind: "sign-in-again" });
    const started = await start();
    expect(started).toMatchObject({ kind: "made", signIn: true });
    if (started.kind !== "made") return;
    const id = started.item.id;
    expect(getGeneration(id)?.status).toBe("queued");
    expect(posts()).toHaveLength(0);
    await signIn();
    runs.resumeAfterSignIn(OWNER, HOST);
    expect((await follow(id)).status).toBe("succeeded");
    expect(posts()).toHaveLength(1);
  });
});

describe("what the linked Fuobe answers a run with", () => {
  const answerRuns = (status: number, body: unknown) => {
    host.answer = (c: HostCall) => (c.method === "POST" && c.path === "/api/v1/runs" ? { status, body } : undefined);
  };
  const remoteRows = () => (db().prepare("SELECT COUNT(*) AS n FROM generations WHERE provider = 'remote'").get() as { n: number }).n;

  it("an app too old for the run: its tile stays and says to update, in the app's own words", async () => {
    answerRuns(409, { error: "Update the app to run this.", code: "update-app" });
    const started = await start();
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    expect(started.item).toMatchObject({ status: "failed", error: REMOTE_WORDS.update });
    expect(REMOTE_WORDS.update).toBe("This needs a newer version of Fuobe. Update the app, then run it again.");
    expect(rowOf(started.item.id)).toMatchObject({ state: "ended" });
  });

  it("a card: nothing is made here, and the card is the linked Fuobe's, with its links on its own pages", async () => {
    const before = remoteRows();
    answerRuns(409, {
      error: "There's a step for you on this Fuobe first.",
      code: "action-needed",
      card: { title: "One quick step", text: "Do this, then run it again.", link: { label: "Open it", url: `${HOST}/account` }, links: [{ label: "More", url: "https://elsewhere.example/more" }, { label: "Plain", url: "http://elsewhere.example/x" }] },
    });
    const started = await start();
    expect(started.kind).toBe("refused");
    if (started.kind !== "refused") return;
    expect(remoteRows()).toBe(before);
    const card = place.cardDetail(OWNER, HOST, started.refusal.card, { code: started.refusal.code, error: started.refusal.error });
    expect(card).toEqual({
      code: "action-needed",
      error: "Do this, then run it again.",
      title: "One quick step",
      links: [{ label: "More", url: "https://elsewhere.example/more" }],
      action: { label: "Open it", url: `${HOST}/account` },
    });
  });

  it("no card and an address to go on at: one button that opens it there", () => {
    const hostName = new URL(HOST).host;
    expect(place.cardDetail(OWNER, HOST, undefined, { code: "action-needed", error: "A step waits.", continueUrl: `${HOST}/continue/abc` })).toEqual({
      code: "action-needed",
      error: "A step waits.",
      action: { label: `Continue on ${hostName}`, url: `${HOST}/continue/abc` },
    });
    // An address that isn't the linked Fuobe's own is never opened.
    expect(place.cardDetail(OWNER, HOST, undefined, { code: "action-needed", continueUrl: "https://elsewhere.example/x" })).toBeNull();
    expect(place.cardDetail(OWNER, HOST, undefined, { code: "action-needed", accountUrl: `${HOST}/settings#account` })?.action).toEqual({ label: `Continue on ${hostName}`, url: `${HOST}/settings#account` });
  });

  it("a changed price: the card offers the run again, with the new value kept here and sent back as it is", () => {
    const shown = { v: 2, sealed: "by the other side" };
    const card = place.cardDetail(OWNER, HOST, { title: "The price changed", text: "It is different now.", lines: [{ text: "as the other side words it", sub: "its second line" }], shown }, { code: "action-needed" });
    expect(card).toMatchObject({ code: "price-changed", title: "The price changed", quote: { allowed: true, text: "as the other side words it", sub: "its second line" } });
    const name = card!.quote!.priceVersion;
    expect(name.startsWith(place.SHOWN_MARK)).toBe(true);
    // The page holds a name, never the value.
    expect(name).not.toContain("sealed");
    expect(place.shownFor(OWNER, name)).toEqual(shown);
    expect(place.shownFor(OWNER, "linked:made-up")).toBeUndefined();
    expect(place.shownFor(OWNER, "v7")).toBeUndefined();
  });

  it("the value kept is the person's own: the name gives nothing to anyone else", () => {
    const shown = { v: 3, sealed: "for the owner" };
    const name = place.cardDetail(OWNER, HOST, { lines: [{ text: "as the other side words it" }], shown }, { code: "action-needed" })!.quote!.priceVersion;
    expect(place.shownFor(OWNER, name)).toEqual(shown);
    expect(place.shownFor("account:someone-else", name)).toBeUndefined();
    expect(place.shownFor(`account:${accountId}`, name)).toBeUndefined();
  });

  it("many people checking at once never push out the value a person is about to send with Run", () => {
    const keep = (who: string, v: number) => place.cardDetail(who as `account:${string}`, HOST, { lines: [{ text: "as the other side words it" }], shown: { v } }, { code: "action-needed" })!.quote!.priceVersion;
    const mine = keep(OWNER, -1);
    for (let i = 0; i < 2500; i++) keep(`account:busy-${i % 40}`, i);
    expect(place.shownFor(OWNER, mine)).toEqual({ v: -1 });
    // One person's own many checks push out only their own oldest values.
    const first = keep("account:one", 0);
    for (let i = 1; i <= 100; i++) keep("account:one", i);
    const last = keep("account:one", 101);
    expect(place.shownFor("account:one", first)).toBeUndefined();
    expect(place.shownFor("account:one", last)).toEqual({ v: 101 });
    expect(place.shownFor(OWNER, mine)).toEqual({ v: -1 });
  });

  it("a value that comes with no line to show isn't kept: nothing goes back that the person didn't read", async () => {
    const shown = { v: 4, sealed: "with nothing to read" };
    // A card with the value and no line isn't a card to run again from.
    expect(place.cardDetail(OWNER, HOST, { shown }, { code: "action-needed" })).toBeNull();
    expect(place.cardDetail(OWNER, HOST, { title: "A step", shown, lines: [] }, { code: "action-needed" })).toEqual({ code: "action-needed", error: "", title: "A step" });
    // Nobody to show it to (a run that goes on in the background): never kept.
    expect(place.cardDetail(null, HOST, { lines: [{ text: "a line" }], shown }, { code: "action-needed" })).toBeNull();
    // The check before Run: the same.
    host.answer = (c) => (c.path === "/api/v1/runs/check" ? { status: 200, body: { run: true, lines: [], shown } } : undefined);
    const bare = await place.remoteCheck(OWNER, HOST, { feature: "image", modelId: "oss-z-image-turbo", prompt: "x" });
    expect(bare).toMatchObject({ there: true, check: { quote: { allowed: true, priceVersion: "", text: "" } } });
    host.answer = (c) => (c.path === "/api/v1/runs/check" ? { status: 200, body: { run: true, lines: [{ text: "its line" }], shown } } : undefined);
    const lined = await place.remoteCheck(OWNER, HOST, { feature: "image", modelId: "oss-z-image-turbo", prompt: "x" });
    const quote = "there" in lined && lined.there ? lined.check.quote : undefined;
    expect(quote?.text).toBe("its line");
    expect(place.shownFor(OWNER, quote?.priceVersion)).toEqual(shown);
  });

  it("a button the linked Fuobe gave is pressed there, under its own key", async () => {
    const card = place.cardDetail(OWNER, HOST, { text: "Tell me when.", button: { key: "notify.me", label: "Tell me", text: "Noted." } }, { code: "action-needed" });
    expect(card?.offer).toEqual({ key: "linked:notify.me", label: "Tell me", text: "Noted." });
    host.answer = (c) => (c.path === "/api/v1/button" ? { status: 200, body: { ok: true, text: "Thanks, noted." } } : undefined);
    expect(await place.pressButton(OWNER, HOST, "linked:notify.me")).toEqual({ ok: true, text: "Thanks, noted." });
    expect(host.callsOf("POST", "/api/v1/button")[0].body).toEqual({ key: "notify.me" });
    expect(await place.pressButton(OWNER, HOST, "linked:not a key")).toEqual({ ok: false });
  });

  it("a run it holds: the row is made, its tile shows the card's line, and it moves on by itself", async () => {
    let n = 0;
    host.answer = (c) => {
      if (c.method === "POST" && c.path === "/api/v1/runs") return { status: 201, body: { run: { id: "ab".repeat(10), state: "waiting", createdAt: Date.now(), outputs: [], card: { title: "One quick step", text: "One more step and your run starts.", link: { label: "Details", url: `${HOST}/account` } }, continueUrl: `${HOST}/account` } } };
      if (c.method === "GET" && c.path === `/api/v1/runs/${"ab".repeat(10)}`) return n++ < 1 ? { status: 200, body: { run: { id: "ab".repeat(10), state: "waiting", createdAt: Date.now(), outputs: [], line: { place: 3, waitSeconds: 40 } } } } : { status: 200, body: { run: { id: "ab".repeat(10), state: "stopped", createdAt: Date.now(), outputs: [] } } };
      return undefined;
    };
    const started = await start();
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    expect(started.card).toMatchObject({ title: "One quick step", error: "One more step and your run starts.", action: { label: "Details", url: `${HOST}/account` } });
    expect(started.item.status).toBe("queued");
    // The tile's line is the card's own title (the page adds that it starts by itself).
    expect(getGeneration(started.item.id)).toMatchObject({ queue: { place: 0, waitsFor: "One quick step" } });
    expect(runs.heldCard(started.item.id)).toMatchObject({ title: "One quick step" });
    // It moves on by itself: let go there, it is in line with its place, and the card is gone.
    await runs.stepRun(started.item.id);
    expect(getGeneration(started.item.id)).toMatchObject({ status: "queued", queue: { place: 3, etaSeconds: 40 } });
    expect(runs.heldCard(started.item.id)).toBeNull();
    await follow(started.item.id);
    expect(getGeneration(started.item.id)?.status).toBe("canceled");
    expect(runs.heldCard(started.item.id)).toBeNull();
  });
});

describe("the files a run needs", () => {
  const upload = () => storage.saveFile({ data: Buffer.concat([TINY_PNG, crypto.randomBytes(12)]), contentType: "image/png", source: "upload", name: "picture.png" }).url;
  const sends = () => host.callsOf("POST", "/api/v1/uploads");
  const checks = () => host.callsOf("POST", "/api/v1/uploads/check");
  const forget = () => remoteDb().prepare("DELETE FROM remote_files").run();

  it("are named in the request's inputs and the top of its extras, and sent under the linked Fuobe's own addresses", () => {
    const body = { feature: "image", inputs: { images: ["/api/files/uploads/a.png", "https://elsewhere.example/b.png"], mask: "data:image/png;base64,AAAA", note: "words" }, params: { extra: { ref: "/api/files/uploads/c.png", deep: { ref: "/api/files/uploads/d.png" } } } };
    expect(runs.requestFiles(body)).toEqual(["/api/files/uploads/a.png", "data:image/png;base64,AAAA", "/api/files/uploads/c.png"]);
    const urls = new Map([["/api/files/uploads/a.png", "/api/v1/files/x/a.png"], ["/api/files/uploads/c.png", "/api/v1/files/x/c.png"]]);
    expect(runs.withHostFiles(body, urls)).toEqual({
      feature: "image",
      inputs: { images: ["/api/v1/files/x/a.png", "https://elsewhere.example/b.png"], mask: "data:image/png;base64,AAAA", note: "words" },
      params: { extra: { ref: "/api/v1/files/x/c.png", deep: { ref: "/api/files/uploads/d.png" } } },
    });
    expect(runs.requestFiles({ feature: "image" })).toEqual([]);
  });

  it("a file the linked Fuobe doesn't have is sent once; asked again, nothing is sent", async () => {
    const ref = upload();
    // Before Run: asked by fingerprint only, nothing sent.
    const before = await runs.hostFiles(OWNER, HOST, [ref], { send: false });
    expect(before).toMatchObject({ ok: true });
    expect(before.ok && before.urls.size).toBe(0);
    expect(checks()).toHaveLength(1);
    expect(sends()).toHaveLength(0);
    const file = await storage.readRef(ref);
    expect((checks()[0].body as { files: unknown[] }).files).toEqual([{ sha256: crypto.createHash("sha256").update(file.data).digest("hex"), size: file.data.length }]);
    // On Run: sent.
    const sent = await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    expect(sent.ok && sent.urls.get(ref)).toMatch(/^\/api\/v1\/files\//);
    expect(sends()).toHaveLength(1);
    expect(sends()[0].size).toBe(file.data.length);
    // The next run with the same file: its address is known, and nothing is asked or sent.
    host.reset();
    const again = await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    expect(again.ok && again.urls.get(ref)).toBe(sent.ok && sent.urls.get(ref));
    expect(host.calls).toHaveLength(0);
  });

  it("a file it already has is found by its fingerprint, and never sent a second time", async () => {
    const ref = upload();
    const first = await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    // This install forgot where the file is there (a new data folder, a sign-in on another install).
    forget();
    host.reset();
    const second = await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    expect(second.ok && second.urls.get(ref)).toBe(first.ok && first.urls.get(ref));
    expect(checks()).toHaveLength(1);
    expect(sends()).toHaveLength(0);
  });

  it("a file cut off half-way is sent again from the start, and is there once", async () => {
    const ref = upload();
    let cut = 0;
    host.cutBody = (c) => c.method === "POST" && c.path === "/api/v1/uploads" && cut++ === 0;
    await expect(runs.hostFiles(OWNER, HOST, [ref], { send: true })).rejects.toMatchObject({ kind: "unreachable" });
    const kept = () => storage.listAssets({ source: "upload", accountId }).length;
    const before = kept();
    const sent = await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    expect(sent.ok && sent.urls.get(ref)).toMatch(/^\/api\/v1\/files\//);
    expect(kept()).toBe(before + 1);
    // Tried once more after it arrived whole: found, not sent.
    forget();
    await runs.hostFiles(OWNER, HOST, [ref], { send: true });
    expect(kept()).toBe(before + 1);
  });

  it("a run that waits because a file was cut off sends it once and goes on", async () => {
    const ref = upload();
    let cut = 0;
    host.cutBody = (c) => c.method === "POST" && c.path === "/api/v1/uploads" && cut++ === 0;
    const started = await start({ request: { ...IMAGE, prompt: "with a picture", inputs: { images: [ref] } } as GenerationRequest });
    expect(started.kind).toBe("made");
    if (started.kind !== "made") return;
    const id = started.item.id;
    expect(rowOf(id)).toMatchObject({ state: "new", tries: 1 });
    await runs.stepRun(id);
    expect(sends()).toHaveLength(1);
    const body = posts().at(-1)?.body as { inputs?: { images?: string[] } } | undefined;
    // The run names the file as the linked Fuobe keeps it, never by this install's address.
    expect(body?.inputs?.images?.[0]).toMatch(/^\/api\/v1\/files\//);
  });
});

describe("a run the person's own GPU couldn't make", () => {
  /** A run of the owner's own ComfyUI that failed, as its row reads. */
  const failedOwn = (o: { modelId?: string; provider?: string; status?: string; dependsOn?: string; source?: string } = {}) => {
    const id = `own-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const request = { feature: "image", modelId: o.modelId ?? "oss-z-image-turbo", prompt: `a kite ${id}`, sourceName: "the owner", ...(o.source && { source: o.source }) };
    db()
      .prepare(
        `INSERT INTO generations (id, batch_id, feature, preset_id, model_id, engine, provider, op, kind, status, progress, message, prompt, request_json, outputs_json, error, cost_usd, favorite, created_at, updated_at, completed_at, depends_on)
         VALUES (?, NULL, 'image', NULL, ?, 'open', ?, 't2i', 'image', ?, NULL, NULL, ?, ?, '[]', 'Your GPU ran out of memory.', NULL, 0, ?, ?, ?, ?)`,
      )
      .run(id, request.modelId, o.provider ?? "comfyui", o.status ?? "failed", request.prompt, JSON.stringify(request), now, now, now, o.dependsOn ?? null);
    return id;
  };
  const movedTo = (id: string) => remoteDb().prepare("SELECT id FROM remote_runs WHERE moved_from = ?").pluck().get(id) as string | undefined;

  it("is made on the linked Fuobe by itself once the person said yes, once, and its tile says where it went", async () => {
    place.setRemotePick(OWNER, { auto: "on" });
    try {
      const id = failedOwn();
      expect(await runs.moveFailedRun(id, undefined)).toBe(true);
      const to = movedTo(id);
      expect(to).toBeTruthy();
      expect(getGeneration(id)).toMatchObject({ status: "failed", movedTo: to });
      // Asked again (a second process, a second failure note): nothing more is made.
      expect(await runs.moveFailedRun(id, undefined)).toBe(false);
      expect(posts()).toHaveLength(1);
      expect(posts()[0].body).toMatchObject({ feature: "image", modelId: "oss-z-image-turbo", requestId: requestIdFor(to!) });
      expect(posts()[0].body).not.toHaveProperty("sourceName");
      const done = await follow(to!);
      expect(done).toMatchObject({ status: "succeeded", provider: "remote" });
    } finally {
      place.setRemotePick(OWNER, { auto: "off" });
    }
  });

  it("stays where it is while the person hasn't said yes, for a run that didn't fail, and for one of another kind", async () => {
    const id = failedOwn();
    expect(await runs.moveFailedRun(id, undefined)).toBe(false);
    place.setRemotePick(OWNER, { auto: "on" });
    try {
      expect(await runs.moveFailedRun(failedOwn({ status: "canceled" }), undefined)).toBe(false);
      expect(await runs.moveFailedRun(failedOwn({ provider: "fal", modelId: "nano-banana-pro" }), undefined)).toBe(false);
      expect(await runs.moveFailedRun("no-such-run", undefined)).toBe(false);
      // Signed out: nothing is asked of the linked Fuobe.
      link.forgetLink(OWNER);
      expect(await runs.moveFailedRun(failedOwn(), undefined)).toBe(false);
      expect(posts()).toHaveLength(0);
    } finally {
      place.setRemotePick(OWNER, { auto: "off" });
    }
  });

  it("only a run whose result is of use on its own moves: never a step of a longer run, a script's run only when picked", async () => {
    place.setRemotePick(OWNER, { auto: "on" });
    try {
      // A step that waited for another, and the step another waited for (one id, or a list).
      const first = failedOwn();
      failedOwn({ dependsOn: first, status: "canceled" });
      const listed = failedOwn();
      failedOwn({ dependsOn: JSON.stringify(["other", listed]), status: "canceled" });
      expect(await runs.moveFailedRun(failedOwn({ dependsOn: first }), undefined)).toBe(false);
      expect(await runs.moveFailedRun(first, undefined)).toBe(false);
      expect(await runs.moveFailedRun(listed, undefined)).toBe(false);
      // A script's run stays where it was asked to run, unless the person picked the linked Fuobe.
      expect(await runs.moveFailedRun(failedOwn({ source: "api" }), undefined)).toBe(false);
      expect(posts()).toHaveLength(0);
      place.setRemotePick(OWNER, { pick: "linked" });
      expect(await runs.moveFailedRun(failedOwn({ source: "api" }), undefined)).toBe(true);
      expect(posts()).toHaveLength(1);
    } finally {
      place.setRemotePick(OWNER, { auto: "off", pick: null });
    }
  });

  it("an account's run moves when it was made on its own in a studio, never one a tool made for a project", async () => {
    const here = auth.createAccount(`moves-${crypto.randomUUID().slice(0, 8)}@example.com`, "long enough").id;
    const there = auth.createAccount(`there-${crypto.randomUUID().slice(0, 8)}@example.com`, "long enough").id;
    const who = `account:${here}` as const;
    await signIn(who, there);
    place.setRemotePick(who, { auto: "on" });
    const failed = (standalone: boolean) => {
      const id = `own-${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();
      const request = { feature: "image", modelId: "oss-z-image-turbo", prompt: `a kite ${id}`, ...(standalone && { standalone: true }) };
      asAccount(here, () =>
        db()
          .prepare(
            `INSERT INTO generations (id, feature, model_id, engine, provider, op, kind, status, prompt, request_json, outputs_json, error, favorite, created_at, updated_at, completed_at)
             VALUES (?, 'image', ?, 'open', 'comfyui', 't2i', 'image', 'failed', ?, ?, '[]', 'Your GPU ran out of memory.', 0, ?, ?, ?)`,
          )
          .run(id, request.modelId, request.prompt, JSON.stringify(request), now, now, now),
      );
      return id;
    };
    // (As the failure note runs it: inside the account's own runs.)
    const move = (id: string) => asAccount(here, () => runs.moveFailedRun(id, here));
    try {
      expect(await move(failed(false))).toBe(false);
      expect(posts()).toHaveLength(0);
      expect(await move(failed(true))).toBe(true);
      expect(posts()).toHaveLength(1);
    } finally {
      await link.signOut(who, HOST);
    }
  });

  it("a run the linked Fuobe would take once its lines are read isn't sent by itself: the person's page shows them first", async () => {
    place.setRemotePick(OWNER, { auto: "on" });
    try {
      const shown = { v: 5, sealed: "what the run costs there" };
      host.answer = (c) => (c.method === "POST" && c.path === "/api/v1/runs" ? { status: 409, body: { error: "", code: "price-changed", card: { lines: [{ text: "as the other side words it" }], shown } } } : undefined);
      const id = failedOwn();
      expect(await runs.moveFailedRun(id, undefined)).toBe(false);
      // Asked with nothing shown (nobody read anything), and nothing was made of the answer.
      expect(posts()).toHaveLength(1);
      expect(posts()[0].body).not.toHaveProperty("shown");
      expect(movedTo(id)).toBeUndefined();
      // The failed run says so for a while, and its page takes it from there.
      expect(getGeneration(id)).toMatchObject({ status: "failed", moveAsks: true });
      expect(getGeneration(id)).not.toHaveProperty("movedTo");
      expect(remoteMoved(id, Date.now() + MOVE_ASKS_MS + 1000)).toEqual({});
      // An answer with nothing to read first leaves the run as it was.
      host.answer = (c) => (c.method === "POST" && c.path === "/api/v1/runs" ? { status: 409, body: { error: "A step waits.", code: "action-needed", card: { title: "One quick step", text: "Do this first." } } } : undefined);
      const other = failedOwn();
      expect(await runs.moveFailedRun(other, undefined)).toBe(false);
      expect(getGeneration(other)).not.toHaveProperty("moveAsks");
    } finally {
      place.setRemotePick(OWNER, { auto: "off" });
    }
  });

  it("pressed on its tile with nothing shown before: the card is headed by where the run would go, and a changed price by that", async () => {
    const { remoteTurn } = await import("@/server/remote-turn");
    const shown = { v: 6, sealed: "what the run costs there" };
    host.answer = (c) => (c.method === "POST" && c.path === "/api/v1/runs" ? { status: 409, body: { error: "", code: "price-changed", card: { text: "Its own words.", lines: [{ text: "as the other side words it" }], shown } } } : undefined);
    const turn = (headers: Record<string, string> = {}) =>
      remoteTurn({ request: new Request("http://localhost:3000/api/generations", { method: "POST", headers: { host: "localhost:3000", ...headers } }), viewer: { kind: "owner" }, req: { ...IMAGE, prompt: `a kite ${crypto.randomUUID()}` } as GenerationRequest, body: {}, wish: "pool", preview: false, own: () => true, planned: (fn) => fn() });
    const first = await turn();
    expect(first?.status).toBe(409);
    expect(first?.headers.get("x-fuobe-billing")).toBe("price-changed");
    const card = (await first!.json()) as { code: string; title?: string; error: string; quote: { priceVersion: string; text: string } };
    expect(card).toMatchObject({ code: "price-changed", title: "Run on Ana's render box", error: "Its own words.", quote: { text: "as the other side words it" } });
    expect(posts().at(-1)?.body).not.toHaveProperty("shown");
    // The press on the card sends what it showed; an answer that the price is another one now is a change.
    const again = await turn({ "x-fuobe-shown": encodeURIComponent(JSON.stringify({ amount: 0, priceVersion: card.quote.priceVersion })) });
    expect(posts().at(-1)?.body).toMatchObject({ shown });
    expect((await again!.json()) as object).not.toHaveProperty("title");
  });

  it("a run of Auto goes there as a run of Auto", async () => {
    place.setRemotePick(OWNER, { auto: "on" });
    try {
      const id = failedOwn({ modelId: "oss-auto-image" });
      expect(await runs.moveFailedRun(id, undefined)).toBe(true);
      expect(posts().at(-1)?.body).toMatchObject({ modelId: "oss-auto-image" });
    } finally {
      place.setRemotePick(OWNER, { auto: "off" });
    }
  });
});

describe("a run sent with an API token (a script, the CLI, MCP)", () => {
  const turn = async (o: { token?: string; preview?: boolean; wish?: "pool" } = {}) => {
    const { remoteTurn } = await import("@/server/remote-turn");
    const headers: Record<string, string> = { host: "localhost:3000", ...(o.token && { authorization: `Bearer ${o.token}` }) };
    return remoteTurn({ request: new Request("http://localhost:3000/api/generations", { method: "POST", headers }), viewer: { kind: "owner" }, req: { ...IMAGE, prompt: `a kite ${crypto.randomUUID()}` } as GenerationRequest, body: {}, wish: o.wish, preview: !!o.preview, own: () => true, planned: (fn) => fn() });
  };

  it("names no place: it stays on the person's own GPU once they signed in, and nothing is asked of the linked Fuobe", async () => {
    const { token } = auth.createToken("a script");
    expect(await turn({ token, preview: true })).toBeNull();
    expect(await turn({ token })).toBeNull();
    expect(host.calls).toHaveLength(0);
    // The page's run of the same kind goes there, as before.
    expect((await turn())?.status).toBe(201);
    expect(posts()).toHaveLength(1);
  });

  it("goes there when the person picked the linked Fuobe, or when the run names it", async () => {
    const { token } = auth.createToken("a script");
    place.setRemotePick(OWNER, { pick: "linked" });
    try {
      expect((await turn({ token, preview: true }))?.status).toBe(200);
      expect(host.callsOf("POST", "/api/v1/runs/check")).toHaveLength(1);
      expect((await turn({ token }))?.status).toBe(201);
    } finally {
      place.setRemotePick(OWNER, { pick: null });
    }
    expect((await turn({ token, wish: "pool" }))?.status).toBe(201);
    expect(posts()).toHaveLength(2);
  });
});

describe("a going run's preview picture", () => {
  it("is fetched once for many looks at the same picture, and again once there is a new one", async () => {
    const id = `preview-${crypto.randomUUID().slice(0, 8)}`;
    const runId = crypto.randomBytes(10).toString("hex");
    const line = (n: number) => JSON.stringify({ preview: `/api/v1/runs/${runId}/preview?at=${n}` });
    remoteDb()
      .prepare("INSERT INTO remote_runs (id, who, host, request_id, run_id, state, body_json, line_json, next_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'going', '{}', ?, ?, ?, ?)")
      .run(id, OWNER, HOST, requestIdFor(id), runId, line(1), Date.now() + 3_600_000, Date.now(), Date.now());
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    host.answer = (c) => (c.path.startsWith(`/api/v1/runs/${runId}/preview?`) ? { status: 200, bytes: jpeg, headers: { "content-type": "image/jpeg" } } : undefined);
    const looks = () => host.callsOf("GET", `/api/v1/runs/${runId}/preview`).length;
    try {
      const at = await Promise.all(Array.from({ length: 6 }, () => runs.remotePreview(id)));
      for (const p of at) expect(p?.equals(jpeg)).toBe(true);
      for (let i = 0; i < 3; i++) expect((await runs.remotePreview(id))?.equals(jpeg)).toBe(true);
      expect(looks()).toBe(1);
      remoteDb().prepare("UPDATE remote_runs SET line_json = ? WHERE id = ?").run(line(2), id);
      expect((await runs.remotePreview(id))?.equals(jpeg)).toBe(true);
      expect(looks()).toBe(2);
    } finally {
      remoteDb().prepare("UPDATE remote_runs SET state = 'ended' WHERE id = ?").run(id);
    }
  });
});

describe("a result cut off on its way here", () => {
  const files = /^\/api\/v1\/files\//;
  beforeEach(async () => {
    // Runs earlier tests left going fetch nothing meanwhile: only this test's run is fetched.
    remoteDb().prepare("UPDATE remote_runs SET state = 'ended' WHERE state != 'ended'").run();
    await Promise.allSettled([...(globalThis.__fuobeRemoteSteps?.values() ?? [])]);
    host.reset();
  });
  /** The first fetch of a result stops after 20 bytes. */
  const cutFirst = () => {
    let cut = 0;
    host.cutAnswer = (c) => (c.method === "GET" && files.test(c.path) && !c.headers.range && cut++ === 0 ? 20 : undefined);
  };
  /** The fetches of the run's result (its address there, as the linked Fuobe gives it), by the range each asked for. */
  const fetchesOf = async (id: string) => {
    const read = (await (await link.remoteCall(OWNER, HOST, `/api/v1/runs/${rowOf(id)!.run_id}`)).json()) as { run: { outputs: { url: string }[] } };
    const at = new URL(read.run.outputs[0].url, HOST).pathname;
    return { at, ranges: host.calls.filter((c) => c.method === "GET" && c.path === at).map((c) => c.headers.range ?? "") };
  };
  /** The result as this install keeps it, and as the linked Fuobe has it. */
  const both = async (done: Awaited<ReturnType<typeof follow>>, at: string) => {
    const here = (await storage.readRef(done.outputs[0].url)).data;
    const there = Buffer.from(await (await link.remoteCall(OWNER, HOST, at)).arrayBuffer());
    return { here, there };
  };

  it("is picked up from where it stopped, and is whole", async () => {
    cutFirst();
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const done = await follow(started.item.id);
    expect(done.status).toBe("succeeded");
    const { at, ranges } = await fetchesOf(started.item.id);
    expect(ranges).toEqual(["", "bytes=20-"]);
    const { here, there } = await both(done, at);
    expect(there.length).toBeGreaterThan(20);
    expect(here.equals(there)).toBe(true);
  });

  it("a part that doesn't start where it stopped isn't joined to it: the result is fetched again whole", async () => {
    cutFirst();
    host.answer = (c) => (c.method === "GET" && files.test(c.path) && c.headers.range ? { status: 206, bytes: Buffer.from("not the rest"), headers: { "content-type": "image/png", "content-range": "bytes 0-11/12" } } : undefined);
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const done = await follow(started.item.id);
    expect(done.status).toBe("succeeded");
    host.answer = null;
    const { at, ranges } = await fetchesOf(started.item.id);
    expect(ranges).toEqual(["", "bytes=20-", ""]);
    const { here, there } = await both(done, at);
    expect(here.equals(there)).toBe(true);
  });
});

describe("a result that is larger than there is room for", () => {
  const parts = () => fs.readdirSync(scratchDir()).filter((f) => f.startsWith("linked-"));
  const kept = () => storage.listAssets({ source: "generation" }).length;
  const filePath = /^\/api\/v1\/files\//;

  it("isn't started when it says so itself: the run says why, and nothing of it is kept", async () => {
    const before = kept();
    // A picture of the stand-in ComfyUI weighs more than this.
    runs.REMOTE_RESULT.maxBytes = 20;
    try {
      const started = await start();
      if (started.kind !== "made") throw new Error("not made");
      const done = await follow(started.item.id);
      expect(done).toMatchObject({ status: "failed", error: resultTooLarge("Ana's render box") });
      expect(host.callsOf("GET", filePath).length).toBeGreaterThanOrEqual(1);
      expect(parts()).toEqual([]);
      expect(kept()).toBe(before);
    } finally {
      runs.REMOTE_RESULT.maxBytes = 8 * 2 ** 30;
    }
  });

  it("is stopped while it comes in when it didn't say: what came of it is deleted", async () => {
    const before = kept();
    runs.REMOTE_RESULT.maxBytes = 4000;
    // Sent in pieces with no size said first, and far past the room there is.
    let served = 0;
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      const more = () => {
        if (res.destroyed) return;
        served += 1000;
        if (served > 200_000) return void res.end();
        res.write(Buffer.alloc(1000, 1), () => setTimeout(more, 2));
      };
      more();
    });
    const port = await listenOnFreePort(server);
    const real = globalThis.fetch;
    // (Only the result's own bytes are swapped: the address asked for is still the linked Fuobe's.)
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      return url.origin === HOST && filePath.test(url.pathname) ? real(`http://127.0.0.1:${port}/big`, { signal: init?.signal }) : real(input, init);
    });
    try {
      const started = await start();
      if (started.kind !== "made") throw new Error("not made");
      const done = await follow(started.item.id);
      expect(done).toMatchObject({ status: "failed", error: resultTooLarge("Ana's render box") });
      // Stopped near the room there was, not read to its end.
      expect(served).toBeLessThan(100_000);
      expect(parts()).toEqual([]);
      expect(kept()).toBe(before);
    } finally {
      vi.unstubAllGlobals();
      runs.REMOTE_RESULT.maxBytes = 8 * 2 ** 30;
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("an account's result never goes past the room its files have left", async () => {
    const mine = auth.createAccount("room@example.com", "long enough").id;
    const who = `account:${mine}`;
    await signIn(who, auth.createAccount("room-there@example.com", "long enough").id);
    // Its files are 30 bytes short of full.
    db()
      .prepare("INSERT INTO assets (id, kind, name, rel_path, content_type, size, source, generation_id, created_at, account_id) VALUES (?, 'image', 'kept', 'uploads/kept.png', 'image/png', ?, 'upload', NULL, ?, ?)")
      .run(`kept-${mine}`, accountTotalBytes(mine) - 30, Date.now(), mine);
    try {
      const started = await start({ who });
      if (started.kind !== "made") throw new Error("not made");
      const done = await follow(started.item.id);
      expect(done).toMatchObject({ status: "failed", error: filesFullMessage(mine) });
      expect(parts()).toEqual([]);
      expect(storage.listAssets({ source: "generation", accountId: mine })).toHaveLength(0);
    } finally {
      db().prepare("DELETE FROM assets WHERE id = ?").run(`kept-${mine}`);
      link.forgetLink(who);
    }
  });
});

describe("what this install says of itself", () => {
  it("its id goes only with a call as a signed-in person, never with the name read", async () => {
    host.reset();
    await link.readRemoteSite(HOST, { fresh: true });
    const site = host.callsOf("GET", "/api/v1/site");
    expect(site).toHaveLength(1);
    expect(site[0].headers).not.toHaveProperty("x-fuobe-install");
    expect(site[0].headers["x-fuobe-app-version"]).toBeTruthy();
    await link.remoteCall(OWNER, HOST, "/api/v1/account");
    expect(host.callsOf("GET", "/api/v1/account")[0].headers["x-fuobe-install"]).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });
});

describe("runs that are given up here", () => {
  it("a deleted account's going runs are stopped on the linked Fuobe, and its link is ended there", async () => {
    const mine = auth.createAccount("leaving@example.com", "long enough").id;
    const there = auth.createAccount("leaving-there@example.com", "long enough").id;
    const who = `account:${mine}`;
    await signIn(who, there);
    expect(apps.listGrants(there)).toHaveLength(1);
    comfy.opts.delayMs = 4000;
    const started = await start({ who });
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    expect(rowOf(id)).toMatchObject({ state: "going" });
    host.reset();
    runs.clearRemote(mine);
    // Nothing of it is kept here from that moment.
    expect(rowOf(id)).toBeUndefined();
    expect(link.linkView(who, HOST).state).toBe("none");
    await vi.waitFor(() => expect(apps.listGrants(there)).toHaveLength(0), { timeout: 10_000 });
    expect(host.callsOf("POST", /^\/api\/v1\/runs\/[a-f0-9]{20}\/cancel$/)).toHaveLength(1);
  });

  it("a run that went to a Fuobe this install doesn't link to any more ends here, and nothing is asked of that address", async () => {
    comfy.opts.delayMs = 3000;
    const started = await start();
    if (started.kind !== "made") throw new Error("not made");
    const id = started.item.id;
    // The run as one that went to another address, before the setting was changed.
    remoteDb().prepare("UPDATE remote_runs SET host = 'https://old.example', next_at = 0 WHERE id = ?").run(id);
    const called: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      called.push(String(input instanceof Request ? input.url : input));
      return real(input, init);
    });
    try {
      await runs.resumeRemoteRuns();
      expect(getGeneration(id)).toMatchObject({ status: "failed", error: notLinkedNow("old.example") });
      expect(rowOf(id)).toMatchObject({ state: "ended" });
      expect(called.filter((u) => u.includes("old.example"))).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the event stream", () => {
  it("is read as its events, whatever the chunks", () => {
    const whole = 'id: 3\nevent: run\ndata: {"a":1}\n\n: keep-alive\n\nid: 4\ndata: {"a":2}\n\nid: 5\ndata: {"par';
    const { events, rest } = runs.sseEvents(whole);
    expect(events).toEqual([{ id: "3", data: '{"a":1}' }, { id: "4", data: '{"a":2}' }]);
    expect(rest).toBe('id: 5\ndata: {"par');
    expect(runs.sseEvents(`${rest}t":true}\r\n\r\n`).events).toEqual([{ id: "5", data: '{"part":true}' }]);
  });
});
