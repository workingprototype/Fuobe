/**
 * The studio's second address (bin/lib/worker/direct.mjs, worker.json `studioDirect`): the setting, the calls to the
 * second address with the certificate there checked against the studio's own name, and the change of address. The
 * studio's addresses are stand-ins on free local ports: a main address that takes calls and never answers (or answers
 * when a test says so), and HTTPS stand-ins with certificates from a test authority (tests/helpers/test-certs.ts) for
 * the test name studio.test, for another name, and from an authority the worker doesn't trust. The clock that decides
 * when to change address is a test clock; the calls themselves are real.
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DIRECT, directOf, StudioRoute, tlsFetch, unreachable } from "../bin/lib/worker/direct.mjs";
import { RETRY, retrying } from "../bin/lib/worker/retry.mjs";
import { testAuthority, testServerCert, type TestCert } from "./helpers/test-certs";

const NAME = "studio.test";
const ca = testAuthority();
const studioCert = testServerCert(ca, [NAME]);
const otherNameCert = testServerCert(ca, ["other.test"]);
const untrustedCert = testServerCert(testAuthority("Another test CA"), [NAME]);

interface Seen {
  method: string;
  url: string;
  host?: string;
  sni?: string | false;
  auth?: string;
  length?: string;
  body: Buffer;
}

interface StandIn {
  url: string;
  port: number;
  seen: Seen[];
  /** "answer": JSON at once; "hang": takes the call and never answers; "busy": 503 at once. */
  mode: "answer" | "hang" | "busy";
  close: () => Promise<void>;
}

/** Answers a stand-in gives: a file for an input, the body's length for a part of a result, else JSON. */
function handler(s: StandIn) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const sock = req.socket as unknown as { servername?: string | false };
      s.seen.push({ method: req.method ?? "", url: req.url ?? "", host: req.headers.host, sni: sock.servername, auth: req.headers.authorization, length: req.headers["content-length"], body: Buffer.concat(chunks) });
      if (s.mode === "hang") return;
      if (s.mode === "busy") return void res.writeHead(503, { "content-type": "text/html" }).end("<html>busy</html>");
      if (req.url?.includes("/inputs/")) return void res.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.alloc(300_000, 7));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, received: Buffer.concat(chunks).length }));
    });
  };
}

async function standIn(cert?: TestCert): Promise<StandIn> {
  const s = { seen: [], mode: "answer" } as unknown as StandIn;
  const server = cert ? https.createServer({ cert: cert.cert, key: cert.key }, handler(s)) : http.createServer(handler(s));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  s.port = port;
  s.url = `${cert ? "https" : "http"}://127.0.0.1:${port}`;
  s.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return s;
}

/** A free local port with nothing listening on it (a call there is refused at once). */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** A clock that moves only when a test moves it. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, add: (ms: number) => void (t += ms) };
}

let main: StandIn;
let direct: StandIn;
let otherName: StandIn;
let untrusted: StandIn;
let elsewhere: StandIn;
beforeAll(async () => {
  [main, direct, otherName, untrusted, elsewhere] = await Promise.all([standIn(), standIn(studioCert), standIn(otherNameCert), standIn(untrustedCert), standIn()]);
});
afterAll(async () => {
  await Promise.all([main, direct, otherName, untrusted, elsewhere].map((s) => s?.close()));
});
beforeEach(() => {
  for (const s of [main, direct, otherName, untrusted, elsewhere]) {
    s.seen.length = 0;
    s.mode = "answer";
  }
});

const causeCode = async (p: Promise<unknown>) => {
  const e = (await p.then(
    () => null,
    (x: unknown) => x,
  )) as { message?: string; cause?: { code?: string } } | null;
  expect(e?.message).toBe("fetch failed");
  return e?.cause?.code;
};

describe("worker.json studioDirect", () => {
  it("is an https address and port, with the name its certificate must carry (by default the main address's)", () => {
    expect(directOf(undefined, "https://studio.example.com")).toBeNull();
    expect(directOf(null, "https://studio.example.com")).toBeNull();
    expect(directOf({ url: "https://203.0.113.7:8443/", servername: "Studio.Example.com" }, "https://studio.example.com")).toEqual({ url: "https://203.0.113.7:8443", servername: "studio.example.com" });
    expect(directOf({ url: "https://203.0.113.7:8443" }, "https://studio.example.com/")).toEqual({ url: "https://203.0.113.7:8443", servername: "studio.example.com" });
    expect(directOf({ url: "https://[2001:db8::7]:8443", servername: "studio.example.com" }, "https://studio.example.com")).toEqual({ url: "https://[2001:db8::7]:8443", servername: "studio.example.com" });
  });

  it("says why it can't be used: never plain http, never a path or a user name, and a name that isn't an address", () => {
    const site = "https://studio.example.com";
    for (const bad of [
      "https://203.0.113.7:8443",
      ["https://203.0.113.7:8443"],
      { url: "http://203.0.113.7:8080" },
      { url: "not an address" },
      { url: "https://203.0.113.7:8443/studio" },
      { url: "https://203.0.113.7:8443/?a=1" },
      { url: "https://me:secret@203.0.113.7:8443" },
      { url: "https://203.0.113.7:8443", servername: "203.0.113.7" },
      { url: "https://203.0.113.7:8443", servername: "localhost" },
      { url: "https://203.0.113.7:8443", servername: "bad_name.example.com" },
    ]) {
      expect(directOf(bad, site), JSON.stringify(bad)).toMatchObject({ problem: expect.stringMatching(/^studioDirect in worker\.json /) });
    }
    // No servername and a main address that is an IP: there is no name to check the certificate against.
    expect(directOf({ url: "https://203.0.113.7:8443" }, "http://127.0.0.1:3000")).toMatchObject({ problem: expect.stringContaining("servername") });
  });
});

describe("calls to the second address check its certificate against the studio's name", () => {
  it("connects to the address, sends the studio's name as the TLS name and the Host, and takes its certificate", async () => {
    const f = tlsFetch({ servername: NAME, ca: ca.cert });
    try {
      const res = await f(`${direct.url}/api/gpu/computer/beat?n=1`, {
        method: "POST",
        headers: { Authorization: "Bearer fuobe_wkr_test", "Content-Type": "application/json", Host: "elsewhere.example" },
        body: JSON.stringify({ device: "worker" }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, received: 19 });
      expect(direct.seen).toHaveLength(1);
      expect(direct.seen[0]).toMatchObject({ method: "POST", url: "/api/gpu/computer/beat?n=1", host: NAME, sni: NAME, auth: "Bearer fuobe_wkr_test", length: "19" });
      expect(direct.seen[0].body.toString()).toBe('{"device":"worker"}');
    } finally {
      f.close();
    }
  });

  it("refuses a certificate for another name, before any call goes out", async () => {
    const f = tlsFetch({ servername: NAME, ca: ca.cert });
    try {
      expect(await causeCode(f(`${otherName.url}/api/gpu/computer/beat`, { method: "POST", body: "{}" }))).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
      expect(otherName.seen).toEqual([]);
    } finally {
      f.close();
    }
  });

  it("refuses a certificate from an authority it doesn't trust, and the test's own without its authority", async () => {
    const f = tlsFetch({ servername: NAME, ca: ca.cert });
    const plain = tlsFetch({ servername: NAME });
    try {
      expect(await causeCode(f(`${untrusted.url}/api/gpu/computer/beat`, { method: "POST", body: "{}" }))).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
      expect(untrusted.seen).toEqual([]);
      // Only the authorities Node trusts: the test authority isn't one of them, so even the right name is refused.
      expect(await causeCode(plain(`${direct.url}/api/gpu/computer/beat`, { method: "POST", body: "{}" }))).toMatch(/UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED|UNABLE_TO_GET_ISSUER/);
      expect(direct.seen).toEqual([]);
    } finally {
      f.close();
      plain.close();
    }
  });

  it("sends a part of a result and reads an input as fetch does, and keeps its connection between calls", async () => {
    const f = tlsFetch({ servername: NAME, ca: ca.cert });
    try {
      const part = new Blob([Buffer.alloc(1_500_000, 3)]);
      const put = await f(`${direct.url}/api/gpu/computer/tasks/t1/outputs/0?offset=0&total=1500000`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: part });
      expect(await put.json()).toEqual({ ok: true, received: 1_500_000 });
      expect(direct.seen[0]).toMatchObject({ method: "PUT", length: "1500000" });
      const input = await f(`${direct.url}/api/gpu/computer/tasks/t1/inputs/0`, { headers: { "X-Fuobe-Lease": "l" } });
      expect(input.headers.get("content-type")).toBe("application/octet-stream");
      const bytes = Buffer.from(await input.arrayBuffer());
      expect(bytes.length).toBe(300_000);
      expect(bytes.every((b) => b === 7)).toBe(true);
      // A POST with no body still says its length, as fetch does.
      expect((await f(`${direct.url}/api/gpu/computer/claim`, { method: "POST" })).status).toBe(200);
      expect(direct.seen[2]).toMatchObject({ method: "POST", length: "0" });
    } finally {
      f.close();
    }
  });

  it("ends a call that takes too long with the caller's own reason", async () => {
    const f = tlsFetch({ servername: NAME, ca: ca.cert });
    try {
      direct.mode = "hang";
      const e = await f(`${direct.url}/api/gpu/computer/beat`, { method: "POST", body: "{}", signal: AbortSignal.timeout(200) }).catch((x: unknown) => x);
      expect((e as Error).name).toBe("TimeoutError");
      expect(unreachable(e)).toBe(true);
    } finally {
      f.close();
    }
  });
});

describe("the worker changes address while its main one can't be reached", () => {
  const routeFor = (c: ReturnType<typeof clock>, said: string[], o: Partial<ConstructorParameters<typeof StudioRoute>[0]> = {}) =>
    new StudioRoute({
      site: main.url,
      direct: { url: direct.url, servername: NAME },
      fetch: globalThis.fetch,
      directFetch: tlsFetch({ servername: NAME, ca: ca.cert }),
      now: c.now,
      sleep: async () => {},
      log: (l: string) => void said.push(l),
      timing: { probeMs: 300 },
      ...o,
    });
  /** A call as the runner's beat makes it: given up on after a while (200 ms here). */
  const beat = (r: StudioRoute, p = "/api/gpu/computer/beat") => r.fetch(`${main.url}${p}`, { method: "POST", body: "{}", signal: AbortSignal.timeout(200) });
  const missOnce = async (r: StudioRoute) => {
    const e = await beat(r).catch((x: unknown) => x);
    expect((e as Error).name).toBe("TimeoutError");
  };

  it("goes to the second address after a few misses in a short while, says so once, and leaves other addresses alone", async () => {
    const c = clock();
    const said: string[] = [];
    const r = routeFor(c, said);
    try {
      main.mode = "hang";
      await missOnce(r);
      c.add(10_000);
      await missOnce(r);
      expect(r.via).toBe("main");
      expect(said).toEqual([]);
      c.add(10_000);
      await missOnce(r);
      expect(r.via).toBe("direct");
      expect(said).toEqual(["Reaching the studio by its direct address."]);
      // Every studio call now goes to the second address, with its path and query.
      const res = await beat(r, "/api/gpu/computer/tasks/t9/outputs/1?offset=5&total=9");
      expect(res.status).toBe(200);
      expect(direct.seen.map((s) => `${s.method} ${s.url} ${s.host}`)).toEqual([`POST /api/gpu/computer/tasks/t9/outputs/1?offset=5&total=9 ${NAME}`]);
      expect(main.seen).toHaveLength(3);
      // A call to any other address is never changed.
      const other = await r.fetch(`${elsewhere.url}/files/model.safetensors`);
      expect(other.status).toBe(200);
      expect(elsewhere.seen.map((s) => s.url)).toEqual(["/files/model.safetensors"]);
      expect(said).toHaveLength(1);
    } finally {
      r.close();
    }
  });

  it("never changes for a miss now and then, or for a studio that answers with an error", async () => {
    const c = clock();
    const said: string[] = [];
    const r = routeFor(c, said);
    try {
      main.mode = "hang";
      for (let i = 0; i < 4; i++) {
        await missOnce(r);
        c.add(DIRECT.windowMs / 2 + 1);
      }
      expect(r.via).toBe("main");
      // A deploy or a busy studio answers (502, 503): that is the studio answering, never a miss.
      main.mode = "busy";
      for (let i = 0; i < 5; i++) expect((await beat(r)).status).toBe(503);
      expect(r.via).toBe("main");
      expect(direct.seen).toEqual([]);
      expect(said).toEqual([]);
    } finally {
      r.close();
    }
  });

  it("a stop asked for here is no miss", async () => {
    const c = clock();
    const r = routeFor(c, []);
    try {
      main.mode = "hang";
      for (let i = 0; i < 4; i++) {
        const ctrl = new AbortController();
        const p = r.fetch(`${main.url}/api/gpu/computer/beat`, { method: "POST", body: "{}", signal: ctrl.signal });
        setTimeout(() => ctrl.abort(), 50);
        expect(((await p.catch((x: unknown) => x)) as Error).name).toBe("AbortError");
      }
      expect(r.via).toBe("main");
    } finally {
      r.close();
    }
  });

  it("tries the main address again after 30 minutes, beside the calls, and goes back once it answers well", async () => {
    const c = clock();
    const said: string[] = [];
    const r = routeFor(c, said);
    try {
      main.mode = "hang";
      for (let i = 0; i < 3; i++) await missOnce(r);
      expect(r.via).toBe("direct");
      main.seen.length = 0;
      c.add(DIRECT.backAfterMs - 60_000);
      expect((await beat(r)).status).toBe(200);
      expect(r.trying).toBeNull();
      // 30 minutes on: this call goes to the second address, and the main one is tried beside it. Still no answer there.
      c.add(60_000);
      expect((await beat(r)).status).toBe(200);
      expect(r.trying).not.toBeNull();
      await r.trying;
      expect(main.seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/version"]);
      expect(r.via).toBe("direct");
      expect(said).toEqual(["Reaching the studio by its direct address."]);
      // The main address answers again: tried 30 minutes after the last try, it answers three reads in a row.
      main.mode = "answer";
      c.add(DIRECT.backAfterMs - 1000);
      await beat(r);
      expect(r.trying).toBeNull();
      c.add(1000);
      await beat(r);
      await r.trying;
      expect(main.seen.map((s) => s.url)).toEqual(["/api/version", "/api/version", "/api/version", "/api/version"]);
      expect(r.via).toBe("main");
      expect(said).toEqual(["Reaching the studio by its direct address.", "Reaching the studio by its main address again."]);
      const before = direct.seen.length;
      expect((await beat(r)).status).toBe(200);
      expect(direct.seen).toHaveLength(before);
      expect(main.seen.at(-1)?.url).toBe("/api/gpu/computer/beat");
    } finally {
      r.close();
    }
  });

  it("while the second address fails too, tries the main address within a minute", async () => {
    const c = clock();
    const said: string[] = [];
    let refuse = false;
    const failing = async (url: string, init?: RequestInit) => {
      if (refuse) return new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } });
      void url;
      void init;
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    };
    const r = routeFor(c, said, { directFetch: failing });
    try {
      main.mode = "hang";
      for (let i = 0; i < 3; i++) await missOnce(r);
      expect(r.via).toBe("direct");
      main.mode = "answer";
      main.seen.length = 0;
      // Three misses there within the first minute: too soon for another try of the main address.
      for (let i = 0; i < 3; i++) await beat(r).catch(() => null);
      expect(r.trying).toBeNull();
      c.add(DIRECT.retryMainMs);
      for (let i = 0; i < 3; i++) await beat(r).catch(() => null);
      await r.trying;
      expect(r.via).toBe("main");
      expect(main.seen.filter((s) => s.url === "/api/version")).toHaveLength(3);
      // Its port answering with a refusal of its own (not the studio's JSON) counts the same, and is said once.
      main.mode = "hang";
      for (let i = 0; i < 3; i++) await missOnce(r);
      expect(r.via).toBe("direct");
      refuse = true;
      main.mode = "answer";
      c.add(DIRECT.retryMainMs);
      for (let i = 0; i < 3; i++) expect((await beat(r)).status).toBe(403);
      await r.trying;
      expect(r.via).toBe("main");
      expect(said).toEqual([
        "Reaching the studio by its direct address.",
        "Reaching the studio by its main address again.",
        "Reaching the studio by its direct address.",
        "The studio's direct address refused a call (HTTP 403): its port takes the worker's calls only, with a worker's token.",
        "Reaching the studio by its main address again.",
      ]);
    } finally {
      r.close();
    }
  });

  it("a claim waits out a main address that refuses it, and gets its answer by the second address", async () => {
    const c = clock();
    const said: string[] = [];
    const port = await closedPort();
    const r = routeFor(c, said, { site: `http://127.0.0.1:${port}` });
    try {
      const slept: number[] = [];
      const api = retrying(r.fetch, { now: c.now, sleep: async (ms: number) => void (slept.push(ms), c.add(ms)) });
      const res = await api(`http://127.0.0.1:${port}/api/gpu/computer/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(res.status).toBe(200);
      expect(slept).toEqual([1000, 2000, 4000]);
      expect(slept.reduce((a, b) => a + b, 0)).toBeLessThan(RETRY.callMs);
      expect(direct.seen.map((s) => `${s.method} ${s.url}`)).toEqual(["POST /api/gpu/computer/claim"]);
      expect(said).toEqual(["Reaching the studio by its direct address."]);
    } finally {
      r.close();
    }
  });
});
