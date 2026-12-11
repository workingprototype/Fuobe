import "server-only";
import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from "node:worker_threads";

/**
 * One HTTP request, waited for: a worker thread sends it while this thread waits. Only for the few checks that read the
 * start of a stored file at once (a picture's size, a clip's header) when that file is in S3-compatible storage and
 * nothing fetched it ahead (storage.ts warmInputs). Every other read of a stored file goes without waiting.
 *
 * One worker serves every such request, one at a time, and keeps its connections open between requests, so a request
 * costs one round trip, not a new thread and a new secure connection. The request arrives already signed; the worker
 * only sends it.
 */

const WORKER = `const { workerData } = require("node:worker_threads");
const { port, sab } = workerData;
const counter = new Int32Array(sab);
const agents = { "https:": new (require("node:https").Agent)({ keepAlive: true, maxSockets: 2 }), "http:": new (require("node:http").Agent)({ keepAlive: true, maxSockets: 2 }) };
const reply = (id, answer) => {
  port.postMessage({ id, ...answer });
  Atomics.add(counter, 0, 1);
  Atomics.notify(counter, 0);
};
function send(m, again) {
  return new Promise((resolve) => {
    let req = null;
    let answered = false;
    const fail = (e) => {
      if (answered) return;
      answered = true;
      // A kept connection the store closed meanwhile (some stores close it after a "not found"): sent once more, on a
      // new connection.
      if (again && req && req.reusedSocket && e && (e.code === "ECONNRESET" || e.code === "EPIPE" || e.message === "socket hang up")) return resolve(send(m, false));
      resolve({ error: e && e.message === "timeout" ? "timeout" : e && e.message === "too big" ? "too big" : "error" });
    };
    try {
      const u = new URL(m.url);
      req = require(u.protocol === "https:" ? "node:https" : "node:http").request(u, { method: m.method, headers: m.headers, agent: agents[u.protocol] }, (res) => {
        const parts = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > m.maxBytes) return req.destroy(new Error("too big"));
          parts.push(c);
        });
        res.on("end", () => {
          if (answered) return;
          answered = true;
          resolve({ status: res.statusCode, headers: res.headers, body: new Uint8Array(Buffer.concat(parts)) });
        });
        res.on("error", fail);
      });
      req.setTimeout(m.timeout, () => req.destroy(new Error("timeout")));
      req.on("error", fail);
      req.end();
    } catch (e) {
      fail(e);
    }
  });
}
port.on("message", (m) => send(m, true).then((answer) => reply(m.id, answer)));`;

export interface SyncAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

interface Bridge {
  worker: Worker;
  port: MessagePort;
  counter: Int32Array;
  next: number;
}

declare global {
  var __fuobeSyncHttp: Bridge | null | undefined;
}

function bridge(): Bridge {
  const have = globalThis.__fuobeSyncHttp;
  if (have) return have;
  const sab = new SharedArrayBuffer(4);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WORKER, { eval: true, workerData: { port: port2, sab }, transferList: [port2] });
  // It never keeps the server running by itself.
  worker.unref();
  const made: Bridge = { worker, port: port1, counter: new Int32Array(sab), next: 0 };
  const gone = () => {
    if (globalThis.__fuobeSyncHttp === made) globalThis.__fuobeSyncHttp = null;
    port1.close();
  };
  worker.once("error", gone);
  worker.once("exit", gone);
  globalThis.__fuobeSyncHttp = made;
  return made;
}

/** No answer in time, or reads that wait are paused after one that wasn't answered in time (`requestSync`). */
export class SyncTimeout extends Error {}

/** How long reads that wait are refused at once after one wasn't answered in time: the storage is slow just now. */
export const SYNC_PAUSE_MS = 30_000;

declare global {
  /** Until when reads that wait are refused at once (one for the whole server). */
  var __fuobeSyncHttpPausedUntil: number | undefined;
}

function timedOut(): SyncTimeout {
  globalThis.__fuobeSyncHttpPausedUntil = Date.now() + SYNC_PAUSE_MS;
  return new SyncTimeout("The storage didn't answer in time");
}

/**
 * Send a request and wait for its answer (at most `timeoutMs`, 3 s when not given, and a body of at most `maxBytes`).
 * Throws when none came. Once one isn't answered in time, every request for the next SYNC_PAUSE_MS is refused at once
 * (SyncTimeout), so a slow storage holds up the server once, not at every check; the callers read a refusal as "not
 * known".
 */
export function requestSync(req: { url: string; method: string; headers: Record<string, string> }, o: { timeoutMs?: number; maxBytes?: number } = {}): SyncAnswer {
  if ((globalThis.__fuobeSyncHttpPausedUntil ?? 0) > Date.now()) throw new SyncTimeout("The storage was slow to answer just now");
  const timeout = o.timeoutMs ?? 3_000;
  const b = bridge();
  const id = ++b.next;
  // An answer to a request that was given up on earlier is of no use now.
  while (receiveMessageOnPort(b.port));
  let seen = Atomics.load(b.counter, 0);
  b.port.postMessage({ id, url: req.url, method: req.method, headers: req.headers, timeout, maxBytes: o.maxBytes ?? 64 * 1024 * 1024 });
  // The worker sends a request a second time once at most, when a kept connection was closed under it at once; this
  // thread waits for at most a second more than the time given.
  const until = Date.now() + timeout + 1000;
  for (;;) {
    const got = receiveMessageOnPort(b.port)?.message as { id: number; status?: number; headers?: SyncAnswer["headers"]; body?: Uint8Array; error?: string } | undefined;
    if (got) {
      if (got.id !== id) continue;
      if (got.status === undefined) throw got.error === "timeout" ? timedOut() : new Error(got.error === "too big" ? "That file is too large to read at once" : "The storage can't be reached");
      return { status: got.status, headers: got.headers ?? {}, body: Buffer.from(got.body ?? new Uint8Array()) };
    }
    const left = until - Date.now();
    if (left <= 0) throw timedOut();
    // Wakes when the worker has answered anything since `seen` (an answer that came meanwhile wakes it at once).
    Atomics.wait(b.counter, 0, seen, left);
    seen = Atomics.load(b.counter, 0);
  }
}
