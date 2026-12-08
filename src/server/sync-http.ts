import "server-only";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";

/**
 * One HTTP request, waited for: a worker thread sends it while this thread waits. For the few places that read the
 * start of a stored file at once (a picture's size, a clip's header) when that file is in S3-compatible storage.
 * The request arrives already signed; the worker only sends it.
 */

const WORKER = `const { workerData } = require("node:worker_threads");
const { port, sab, url, method, headers, timeout, maxBytes } = workerData;
const flag = new Int32Array(sab);
const done = (answer) => {
  port.postMessage(answer);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
};
try {
  const u = new URL(url);
  const req = require(u.protocol === "https:" ? "node:https" : "node:http").request(u, { method, headers }, (res) => {
    const parts = [];
    let size = 0;
    res.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) return req.destroy(new Error("too big"));
      parts.push(c);
    });
    res.on("end", () => done({ status: res.statusCode, headers: res.headers, body: new Uint8Array(Buffer.concat(parts)) }));
    res.on("error", () => done({ error: "error" }));
  });
  req.setTimeout(timeout, () => req.destroy(new Error("timeout")));
  req.on("error", (e) => done({ error: e && e.message === "timeout" ? "timeout" : e && e.message === "too big" ? "too big" : "error" }));
  req.end();
} catch {
  done({ error: "error" });
}`;

export interface SyncAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** Send a request and wait for its answer (at most `timeoutMs`, a body of at most `maxBytes`). Throws when none came. */
export function requestSync(req: { url: string; method: string; headers: Record<string, string> }, o: { timeoutMs?: number; maxBytes?: number } = {}): SyncAnswer {
  const timeout = o.timeoutMs ?? 15_000;
  const sab = new SharedArrayBuffer(4);
  const flag = new Int32Array(sab);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WORKER, {
    eval: true,
    workerData: { port: port2, sab, url: req.url, method: req.method, headers: req.headers, timeout, maxBytes: o.maxBytes ?? 64 * 1024 * 1024 },
    transferList: [port2],
  });
  try {
    Atomics.wait(flag, 0, 0, timeout + 2000);
    const got = receiveMessageOnPort(port1)?.message as { status?: number; headers?: SyncAnswer["headers"]; body?: Uint8Array; error?: string } | undefined;
    if (!got || got.status === undefined) throw new Error(got?.error === "timeout" || !got ? "The storage didn't answer in time" : got.error === "too big" ? "That file is too large to read at once" : "The storage can't be reached");
    return { status: got.status, headers: got.headers ?? {}, body: Buffer.from(got.body ?? new Uint8Array()) };
  } finally {
    port1.close();
    void worker.terminate();
  }
}
