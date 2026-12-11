import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/temp-dir";

/**
 * Pool worker tokens: a lifetime (FUOBE_WORKER_TOKEN_DAYS, off by default) with the next token in the beat answer of a
 * worker that says it saves tokens, the old token stopping at the new one's first use, and the lifetime given to a worker
 * added before it was set; and alerts in the admin log when a token is used from a new country, a
 * new network, or two networks at once. The admin log and the worker's row never hold an address. Tokens that match no
 * worker are limited per network, before any lookup, and never hold up a worker whose token works.
 */

const dir = tempDir("fuobe-worker-tokens-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:7";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_WORKER_TOKEN_DAYS;
delete process.env.FUOBE_TRUST_PROXY;

const { db } = await import("@/server/db");
const { setSetting } = await import("@/server/settings");
const pool = await import("@/server/computer/pool");
const workers = await import("@/server/computer/workers");
const { callNetwork, principalOf, workerOfCall, WORKER_TOKEN_MISSES } = await import("@/server/computer/http");
const { resetRates } = await import("@/server/rate");
const { POST: unpair } = await import("@/app/api/gpu/computer/unpair/route");

const DAY = 24 * 60 * 60_000;
const MIN = 60_000;
let n = 0;

beforeAll(() => setSetting("comfyWhere", "workers"));
afterEach(() => {
  delete process.env.FUOBE_WORKER_TOKEN_DAYS;
  delete process.env.FUOBE_TRUST_PROXY;
});

const row = (id: string) => workers.getWorker(id)!;
const bearer = (token: string) => `Bearer ${token}`;
/** A beat; `rotate`: the worker says it saves the next token (`canRotateToken`). */
const beat = (id: string, protocol: number, now: number, rotate = true) =>
  pool.workerBeat(row(id), pool.cleanBeat({ device: `wkr-${id}`, protocol, version: "2.0.0", ...(rotate && { canRotateToken: true }), local: { paused: true, why: "here", until: null }, gpu: {}, inventoryHash: null, running: [], stopped: [] }), now);
const alerts = (id: string) =>
  (db().prepare("SELECT actor, target, detail_json FROM admin_audit WHERE action = 'worker.alert' AND target = ? ORDER BY id").all(id) as { actor: string; target: string; detail_json: string }[]).map(
    (r) => ({ actor: r.actor, ...(JSON.parse(r.detail_json) as { kind: string } & Record<string, unknown>) }),
  );

describe("a pool worker's token lifetime", () => {
  it("off by default: no expiry, and no next token in any beat answer", () => {
    const w = pool.addWorker(`no-expiry-${++n}`);
    expect(row(w.id).expires_at).toBeNull();
    const answer = beat(w.id, 2, Date.now() + 400 * DAY).worker;
    expect(answer.token).toBeUndefined();
    // No end date to tell it either.
    expect(answer.tokenExpiresAt).toBeUndefined();
  });

  it("with a lifetime: the next token once half is gone, to a worker that says it saves tokens; the old one stops at its first use", () => {
    process.env.FUOBE_WORKER_TOKEN_DAYS = "10";
    const t0 = Date.now();
    const w = workers.createWorker({ name: `expiring-${++n}`, kind: "pool" }, t0);
    expect(row(w.id).expires_at).toBe(t0 + 10 * DAY);
    // More than half left: nothing yet. A worker that doesn't say it saves tokens never gets one, whatever its protocol.
    expect(beat(w.id, 2, t0 + 4 * DAY).worker.token).toBeUndefined();
    // Every beat answer says when its token ends (a worker with its token in its environment says so on its PC).
    expect(beat(w.id, 2, t0 + 4 * DAY, false).worker.tokenExpiresAt).toBe(t0 + 10 * DAY);
    expect(beat(w.id, 2, t0 + 6 * DAY, false).worker.token).toBeUndefined();
    expect(beat(w.id, 3, t0 + 6 * DAY, false).worker.token).toBeUndefined();
    expect(pool.cleanBeat({ protocol: 2, canRotateToken: "yes" }).canRotateToken).toBeUndefined();
    const offered = beat(w.id, 2, t0 + 6 * DAY).worker.token!;
    expect(offered.value).toMatch(/^fuobe_wkr_[A-Za-z0-9_-]{43}$/);
    expect(offered.expiresAt).toBe(t0 + 16 * DAY);
    expect(JSON.stringify(row(w.id))).not.toContain(offered.value);
    // Not offered again while it waits for its first use (within 10 minutes).
    expect(beat(w.id, 2, t0 + 6 * DAY + MIN).worker.token).toBeUndefined();
    // The old token still works until the new one is used.
    expect(workers.workerFromAuth(bearer(w.token), null, t0 + 6 * DAY + 2 * MIN)?.id).toBe(w.id);
    expect(workers.workerFromAuth(bearer(offered.value), null, t0 + 6 * DAY + 3 * MIN)?.id).toBe(w.id);
    expect(workers.workerFromAuth(bearer(w.token), null, t0 + 6 * DAY + 4 * MIN)).toBeNull();
    expect(row(w.id).expires_at).toBe(t0 + 16 * DAY);
    expect(row(w.id).next_token_hash).toBeNull();
    // Past its expiry a token stops.
    expect(workers.workerFromAuth(bearer(offered.value), null, t0 + 16 * DAY + 1)).toBeNull();
  });

  it("a next token never used is offered again after 10 minutes, and the first one then doesn't work", () => {
    process.env.FUOBE_WORKER_TOKEN_DAYS = "2";
    const t0 = Date.now();
    const w = workers.createWorker({ name: `lost-answer-${++n}`, kind: "pool" }, t0);
    const first = beat(w.id, 2, t0 + 1.5 * DAY).worker.token!;
    const second = beat(w.id, 2, t0 + 1.5 * DAY + 11 * MIN).worker.token!;
    expect(second.value).not.toBe(first.value);
    expect(workers.workerFromAuth(bearer(first.value), null, t0 + 1.5 * DAY + 12 * MIN)).toBeNull();
    expect(workers.workerFromAuth(bearer(second.value), null, t0 + 1.5 * DAY + 12 * MIN)?.id).toBe(w.id);
  });

  it("the owner's new token for a worker drops a next token waiting, and starts a new lifetime", () => {
    process.env.FUOBE_WORKER_TOKEN_DAYS = "2";
    const t0 = Date.now();
    const w = workers.createWorker({ name: `rotated-${++n}`, kind: "pool" }, t0);
    const waiting = beat(w.id, 2, t0 + 1.5 * DAY).worker.token!;
    const fresh = workers.rotateWorker(w.id, t0 + 1.5 * DAY + MIN)!;
    expect(workers.workerFromAuth(bearer(waiting.value), null, t0 + 1.5 * DAY + 2 * MIN)).toBeNull();
    expect(workers.workerFromAuth(bearer(fresh), null, t0 + 1.5 * DAY + 2 * MIN)?.id).toBe(w.id);
    expect(row(w.id).expires_at).toBe(t0 + 1.5 * DAY + MIN + 2 * DAY);
  });

  it("a pool worker added before the lifetime was set gets it from its first call after, then the next token as any other", () => {
    const t0 = Date.now();
    const w = workers.createWorker({ name: `older-${++n}`, kind: "pool" }, t0);
    expect(row(w.id).expires_at).toBeNull();
    process.env.FUOBE_WORKER_TOKEN_DAYS = "4";
    const t1 = t0 + 30 * DAY;
    expect(workers.workerFromAuth(bearer(w.token), null, t1)?.id).toBe(w.id);
    expect(row(w.id).expires_at).toBe(t1 + 4 * DAY);
    // A later call keeps that expiry.
    workers.workerFromAuth(bearer(w.token), null, t1 + DAY);
    expect(row(w.id).expires_at).toBe(t1 + 4 * DAY);
    const next = beat(w.id, 2, t1 + 3 * DAY).worker.token!;
    expect(next.expiresAt).toBe(t1 + 7 * DAY);
    // A worker that never takes it stops at the end of its lifetime.
    expect(workers.workerFromAuth(bearer(w.token), null, t1 + 4 * DAY + 1)).toBeNull();
    expect(workers.workerFromAuth(bearer(next.value), null, t1 + 4 * DAY + 2)?.id).toBe(w.id);
  });

  it("a person's paired ComfyUI keeps its token as before", () => {
    process.env.FUOBE_WORKER_TOKEN_DAYS = "1";
    const p = workers.createWorker({ name: `paired-${++n}`, kind: "personal", principal: "owner" });
    expect(row(p.id).expires_at).toBeNull();
    expect(workers.offerNextToken(row(p.id), Date.now() + 400 * DAY)).toBeNull();
    // Its calls give it no lifetime either.
    expect(workers.workerFromAuth(bearer(p.token), null)?.id).toBe(p.id);
    expect(row(p.id).expires_at).toBeNull();
  });
});

describe("where a pool worker's token is used from", () => {
  it("a new country and a new network are alerts; the first use and the same place again are not", () => {
    const w = pool.addWorker(`places-${++n}`);
    const t0 = Date.now();
    workers.workerFromAuth(bearer(w.token), { country: "IN", network: "203.0.113.0/24" }, t0);
    workers.workerFromAuth(bearer(w.token), { country: "IN", network: "203.0.113.0/24" }, t0 + 60 * MIN);
    expect(alerts(w.id)).toEqual([]);
    workers.workerFromAuth(bearer(w.token), { country: "US", network: "203.0.113.0/24" }, t0 + 120 * MIN);
    workers.workerFromAuth(bearer(w.token), { country: "US", network: "198.51.100.0/24" }, t0 + 180 * MIN);
    const got = alerts(w.id);
    expect(got.map((a) => a.kind)).toEqual(["new-country", "new-network"]);
    expect(got.every((a) => a.actor === "system")).toBe(true);
    expect(got[0]).toMatchObject({ country: "US", known: ["IN"] });
    // Never an address: networks are short hashes, in the log and on the worker's row.
    const kept = JSON.stringify(got) + JSON.stringify(row(w.id));
    expect(kept).not.toContain("203.0.113");
    expect(kept).not.toContain("198.51.100");
  });

  it("two networks within minutes of each other are an alert, once an hour", () => {
    const w = pool.addWorker(`two-${++n}`);
    const t0 = Date.now();
    workers.workerFromAuth(bearer(w.token), { network: "192.0.2.0/24" }, t0);
    workers.workerFromAuth(bearer(w.token), { network: "198.18.0.0/24" }, t0 + MIN);
    workers.workerFromAuth(bearer(w.token), { network: "192.0.2.0/24" }, t0 + 2 * MIN);
    workers.workerFromAuth(bearer(w.token), { network: "198.18.0.0/24" }, t0 + 3 * MIN);
    expect(alerts(w.id).filter((a) => a.kind === "two-sources")).toHaveLength(1);
  });

  it("the network is read only behind a trusted proxy: an IPv4 address's /24", () => {
    const req = new Request("http://localhost/api/gpu/computer/beat", { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(callNetwork(req)).toBeNull();
    process.env.FUOBE_TRUST_PROXY = "1";
    expect(callNetwork(req)).toBe("203.0.113.0/24");
    expect(callNetwork(new Request("http://localhost/", { headers: { "x-forwarded-for": "2001:db8:1:2:3:4:5:6" } }))).toBe("2001:db8:1:2::/64");
  });
});

describe("tokens that match no worker", () => {
  const call = (token: string, from: string | null, path = "beat") =>
    new Request(`http://localhost:3000/api/gpu/computer/${path}`, { method: "POST", headers: { host: "localhost:3000", authorization: bearer(token), ...(from && { "x-forwarded-for": from }) } });
  const status = (r: unknown) => (r instanceof Response ? r.status : 200);
  const made = () => `fuobe_wkr_${"x".repeat(42)}${++n % 10}`;

  it("past the limit in a minute, that network's unknown tokens get 429 before any token is looked up; its working worker and other networks go on", async () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    const w = pool.addWorker(`misses-${++n}`);
    const { limit } = WORKER_TOKEN_MISSES;
    for (let i = 0; i < limit; i++) expect(status(principalOf(call(made(), "203.0.113.9")))).toBe(401);
    const held = principalOf(call(made(), "203.0.113.77"));
    expect(status(held)).toBe(429);
    expect(Number((held as Response).headers.get("retry-after"))).toBeGreaterThan(0);
    // The same network's worker whose token works goes on; an unknown token waits, also on its way to unpair.
    expect(principalOf(call(w.token, "203.0.113.9"))).toBe(`pool:${row(w.id).pool}`);
    expect((await unpair(call(made(), "203.0.113.9", "unpair"))).status).toBe(429);
    // Another network is not held up.
    expect(principalOf(call(w.token, "198.51.100.4"))).toBe(`pool:${row(w.id).pool}`);
    expect(status(principalOf(call(made(), "198.51.100.4")))).toBe(401);
    expect((await unpair(call(made(), "198.51.100.4", "unpair"))).status).toBe(404);
  });

  it("a worker whose token works is never counted, and nothing is counted without a trusted proxy", () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    const w = pool.addWorker(`good-${++n}`);
    for (let i = 0; i < 3 * WORKER_TOKEN_MISSES.limit; i++) expect(principalOf(call(w.token, "192.0.2.10"))).toBe(`pool:${row(w.id).pool}`);
    delete process.env.FUOBE_TRUST_PROXY;
    // Every caller looks the same then: one stranger must not hold up every worker.
    for (let i = 0; i < 2 * WORKER_TOKEN_MISSES.limit; i++) expect(status(principalOf(call(made(), "192.0.2.10")))).toBe(401);
    expect(principalOf(call(w.token, null))).toBe(`pool:${row(w.id).pool}`);
  });

  it("30 and more unknown tokens from a worker's own /24 never hold it up, and nothing is looked up for them once held", async () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    const w = pool.addWorker(`known-${++n}`);
    const { limit } = WORKER_TOKEN_MISSES;
    const junk: number[] = [];
    for (let i = 0; i < 3 * limit; i++) {
      junk.push(status(principalOf(call(made(), `203.0.113.${100 + (i % 50)}`))));
      expect(principalOf(call(w.token, "203.0.113.8"))).toBe(`pool:${row(w.id).pool}`);
    }
    expect(junk.slice(0, limit).every((s) => s === 401)).toBe(true);
    expect(junk.slice(limit).every((s) => s === 429)).toBe(true);
    // Its own calls were never counted, and the network is still held up for the unknown ones.
    const prepare = vi.spyOn(db(), "prepare");
    try {
      expect(status(principalOf(call(made(), "203.0.113.200")))).toBe(429);
      expect((await unpair(call(made(), "203.0.113.200", "unpair"))).status).toBe(429);
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
    }
  });

  it("a new worker's token works at once, held-up network or not; one that stops working is counted again after one lookup", () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    for (let i = 0; i < WORKER_TOKEN_MISSES.limit; i++) principalOf(call(made(), "198.18.5.1"));
    expect(status(principalOf(call(made(), "198.18.5.1")))).toBe(429);
    const fresh = pool.addWorker(`fresh-${++n}`);
    expect(principalOf(call(fresh.token, "198.18.5.2"))).toBe(`pool:${row(fresh.id).pool}`);
    const rotated = workers.rotateWorker(fresh.id)!;
    expect(principalOf(call(rotated, "198.18.5.2"))).toBe(`pool:${row(fresh.id).pool}`);
    // The old token stopped: looked up once (401), then it waits like any unknown token.
    expect(status(principalOf(call(fresh.token, "198.18.5.2")))).toBe(401);
    expect(status(principalOf(call(fresh.token, "198.18.5.2")))).toBe(429);
    workers.revokeWorker(fresh.id);
    expect(status(principalOf(call(rotated, "198.18.5.2")))).toBe(401);
    expect(status(principalOf(call(rotated, "198.18.5.2")))).toBe(429);
  });

  it("a pool worker's next token and a newly paired ComfyUI's token work at once in a held-up network", () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    process.env.FUOBE_WORKER_TOKEN_DAYS = "2";
    for (let i = 0; i < WORKER_TOKEN_MISSES.limit; i++) principalOf(call(made(), "198.18.6.1"));
    expect(status(principalOf(call(made(), "198.18.6.1")))).toBe(429);
    const viaCall = (token: string) => {
      const got = workerOfCall(call(token, "198.18.6.2"), bearer(token));
      return got instanceof Response ? got.status : got?.id;
    };
    // Half its lifetime gone: the beat answer's next token counts as good from the moment it is made.
    const w = workers.createWorker({ name: `next-held-${++n}`, kind: "pool" }, Date.now() - 1.5 * DAY);
    const next = workers.offerNextToken(row(w.id))!;
    expect(next).not.toBeNull();
    expect(viaCall(next.value)).toBe(w.id);
    // A ComfyUI paired now gets its token at its poll: that token counts as good at once too.
    const s = workers.startPairing({ name: `paired-held-${++n}` });
    const approved = workers.approvePairing(s.code, "owner")!;
    const polled = workers.pollPairing(s.id, s.secret);
    if (polled.state !== "approved") throw new Error(`pairing ${polled.state}`);
    expect(viaCall(polled.token)).toBe(approved.workerId);
    // An unknown token from the same network still waits.
    expect(viaCall(made())).toBe(429);
  });

  it("after a restart, the workers used within the day are read back once: they go on; a revoked one doesn't", () => {
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    const used = pool.addWorker(`used-${++n}`);
    const gone = pool.addWorker(`gone-${++n}`);
    const idle = pool.addWorker(`idle-${++n}`);
    expect(principalOf(call(used.token, "192.0.2.20"))).toBe(`pool:${row(used.id).pool}`);
    expect(principalOf(call(gone.token, "192.0.2.20"))).toBe(`pool:${row(gone.id).pool}`);
    workers.revokeWorker(gone.id);
    workers.resetGoodWorkerTokens();
    for (let i = 0; i < WORKER_TOKEN_MISSES.limit; i++) principalOf(call(made(), "192.0.2.99"));
    expect(principalOf(call(used.token, "192.0.2.20"))).toBe(`pool:${row(used.id).pool}`);
    expect(status(principalOf(call(gone.token, "192.0.2.20")))).toBe(429);
    // Never used, made before the restart: it waits until the network's minute is over (then its call counts it).
    expect(status(principalOf(call(idle.token, "192.0.2.20")))).toBe(429);
  });

  it("the tokens kept are bounded: a day after its last good call, or the longest unused past the most kept", () => {
    const t0 = Date.now();
    const a = pool.addWorker(`bound-${++n}`);
    expect(workers.tokenWorkedLately(bearer(a.token), t0 + 1000)).toBe(true);
    expect(workers.tokenWorkedLately(bearer(a.token), t0 + workers.GOOD_WORKER_TOKENS.ms + 1000)).toBe(false);
    expect(workers.tokenWorkedLately(bearer(made()), t0)).toBe(false);
    const max = workers.GOOD_WORKER_TOKENS.max;
    workers.GOOD_WORKER_TOKENS.max = 2;
    try {
      const b = pool.addWorker(`bound-${++n}`);
      const c = pool.addWorker(`bound-${++n}`);
      expect([a, b, c].map((w) => workers.tokenWorkedLately(bearer(w.token)))).toEqual([false, true, true]);
      workers.workerFromAuth(bearer(a.token));
      expect([a, b, c].map((w) => workers.tokenWorkedLately(bearer(w.token)))).toEqual([true, false, true]);
    } finally {
      workers.GOOD_WORKER_TOKENS.max = max;
    }
  });
});
