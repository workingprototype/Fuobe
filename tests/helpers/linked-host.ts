/**
 * Another Fuobe to link to, for the tests of an install that links to one: this process's own linked apps' API
 * (/api/v1/), served over HTTP on a free port of this machine. Calls go through the real routes, so what the linking
 * side reads is what a Fuobe answers.
 *
 * It records every call (never a token: the Authorization header is kept as "Bearer …" or nothing), and can be made to
 * - not answer at all (`down`: the connection is dropped, as a Fuobe that is stopped);
 * - take a call and lose its answer (`loseAnswer`: the route runs, the connection is dropped);
 * - cut an answer off on its way out (`cutAnswer`: its head and that many bytes of its body go, then the connection);
 * - cut a file off on its way in (`cutBody`: the connection is dropped before the route sees the file);
 * - answer a call itself (`answer`: a scripted answer instead of the route's; `bytes` for a body that isn't JSON).
 */
import http from "node:http";
import { listenOnFreePort } from "./fake-billing";

export interface HostCall {
  method: string;
  path: string;
  /** The body of a JSON call, parsed. */
  body?: unknown;
  /** How many bytes came with it. */
  size: number;
  headers: Record<string, string>;
  /** Signed in as an app. */
  bearer: boolean;
}

export interface Scripted {
  status: number;
  body?: unknown;
  /** A body sent as it is (not JSON). */
  bytes?: Uint8Array;
  headers?: Record<string, string>;
}

export interface LinkedHost {
  /** Its address: FUOBE_REMOTE_URL for the install that links to it. */
  url: string;
  calls: HostCall[];
  down: boolean;
  loseAnswer: ((call: HostCall) => boolean) | null;
  /** How many bytes of the answer's body go before the connection is dropped (undefined: all of it). */
  cutAnswer: ((call: HostCall) => number | undefined) | null;
  cutBody: ((call: Pick<HostCall, "method" | "path" | "headers">) => boolean) | null;
  answer: ((call: HostCall) => Scripted | undefined) | null;
  callsOf: (method: string, path: string | RegExp) => HostCall[];
  /** Forget the calls so far and every way of misbehaving. */
  reset: () => void;
  close: () => Promise<void>;
}

type Handler = (request: Request, ctx: never) => Promise<Response> | Response;
type Loaded = Partial<Record<string, Handler>>;
interface Route {
  match: RegExp;
  load: () => Promise<unknown>;
  params?: (m: RegExpMatchArray) => Record<string, unknown>;
}

const id = (m: RegExpMatchArray) => ({ id: decodeURIComponent(m[1]) });
const ROUTES: Route[] = [
  { match: /^\/api\/v1\/site$/, load: () => import("@/app/api/v1/site/route") },
  { match: /^\/api\/v1\/account$/, load: () => import("@/app/api/v1/account/route") },
  { match: /^\/api\/v1\/catalog$/, load: () => import("@/app/api/v1/catalog/route") },
  { match: /^\/api\/v1\/balance$/, load: () => import("@/app/api/v1/balance/route") },
  { match: /^\/api\/v1\/button$/, load: () => import("@/app/api/v1/button/route") },
  { match: /^\/api\/v1\/link\/device$/, load: () => import("@/app/api/v1/link/device/route") },
  { match: /^\/api\/v1\/link\/token$/, load: () => import("@/app/api/v1/link/token/route") },
  { match: /^\/api\/v1\/link\/revoke$/, load: () => import("@/app/api/v1/link/revoke/route") },
  { match: /^\/api\/v1\/uploads$/, load: () => import("@/app/api/v1/uploads/route") },
  { match: /^\/api\/v1\/uploads\/check$/, load: () => import("@/app/api/v1/uploads/check/route") },
  { match: /^\/api\/v1\/runs$/, load: () => import("@/app/api/v1/runs/route") },
  { match: /^\/api\/v1\/runs\/check$/, load: () => import("@/app/api/v1/runs/check/route") },
  { match: /^\/api\/v1\/runs\/([^/]+)$/, load: () => import("@/app/api/v1/runs/[id]/route"), params: id },
  { match: /^\/api\/v1\/runs\/([^/]+)\/cancel$/, load: () => import("@/app/api/v1/runs/[id]/cancel/route"), params: id },
  { match: /^\/api\/v1\/runs\/([^/]+)\/events$/, load: () => import("@/app/api/v1/runs/[id]/events/route"), params: id },
  { match: /^\/api\/v1\/runs\/([^/]+)\/preview$/, load: () => import("@/app/api/v1/runs/[id]/preview/route"), params: id },
  { match: /^\/api\/v1\/files\/(.+)$/, load: () => import("@/app/api/v1/files/[...ref]/route"), params: (m) => ({ ref: m[1].split("/").map(decodeURIComponent) }) },
];

export async function startLinkedHost(): Promise<LinkedHost> {
  const host: Omit<LinkedHost, "url" | "close"> = {
    calls: [],
    down: false,
    loseAnswer: null,
    cutAnswer: null,
    cutBody: null,
    answer: null,
    callsOf: (method, path) => host.calls.filter((c) => c.method === method && (typeof path === "string" ? c.path.split("?")[0] === path : path.test(c.path))),
    reset: () => {
      host.calls.length = 0;
      host.down = false;
      host.loseAnswer = host.cutBody = host.answer = host.cutAnswer = null;
    },
  };
  let origin = "";
  const server = http.createServer(async (req, res) => {
    const drop = () => req.socket.destroy();
    if (host.down) return drop();
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
    const shown = { ...headers, ...(headers.authorization && { authorization: "Bearer …" }) };
    if (host.cutBody?.({ method, path, headers: shown })) {
      // Part of the file arrives, then the connection goes.
      req.once("data", drop);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    let body: unknown;
    if ((headers["content-type"] ?? "").startsWith("application/json")) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {}
    }
    const call: HostCall = { method, path, size: raw.length, headers: shown, bearer: /^Bearer \S+/.test(headers.authorization ?? ""), ...(body !== undefined && { body }) };
    host.calls.push(call);
    try {
      const scripted = host.answer?.(call);
      let answer: Response;
      if (scripted?.bytes) answer = new Response(new Uint8Array(scripted.bytes), { status: scripted.status, headers: { "content-length": String(scripted.bytes.length), ...scripted.headers } });
      else if (scripted) answer = new Response(scripted.body === undefined ? null : JSON.stringify(scripted.body), { status: scripted.status, headers: { "content-type": "application/json", ...scripted.headers } });
      else {
        const route = ROUTES.map((r) => ({ r, m: path.split("?")[0].match(r.match) })).find((x) => x.m);
        const handler = route ? ((await route.r.load()) as Loaded)[method] : undefined;
        if (!route || !handler) answer = new Response(JSON.stringify({ error: "This isn't here.", code: "not-found" }), { status: 404, headers: { "content-type": "application/json" } });
        else {
          const request = new Request(`${origin}${path}`, { method, headers: { ...headers, host: new URL(origin).host }, ...(method !== "GET" && method !== "HEAD" && { body: new Uint8Array(raw) }) });
          answer = await handler(request, { params: Promise.resolve(route.r.params?.(route.m!) ?? {}) } as never);
        }
      }
      if (host.loseAnswer?.(call)) {
        await answer.body?.cancel().catch(() => {});
        return drop();
      }
      const out: Record<string, string> = {};
      answer.headers.forEach((v, k) => (out[k] = v));
      res.writeHead(answer.status, out);
      if (!answer.body) return void res.end();
      const reader = answer.body.getReader();
      res.on("close", () => void reader.cancel().catch(() => {}));
      let left = host.cutAnswer?.(call) ?? Infinity;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.length >= left) {
          // Part of the answer goes out, then the connection.
          await new Promise<void>((r) => res.write(value.subarray(0, left), () => r()));
          await reader.cancel().catch(() => {});
          return drop();
        }
        left -= value.length;
        res.write(value);
      }
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "Try again in a little while.", code: "try-later" }));
      else res.end();
    }
  });
  const port = await listenOnFreePort(server);
  origin = `http://127.0.0.1:${port}`;
  return Object.assign(host, {
    url: origin,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections?.();
        server.close(() => done());
      }),
  });
}
