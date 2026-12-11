import crypto from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";

/**
 * A stand-in for S3-compatible storage on this computer, for tests: the few calls the storage layer uses (put, get with
 * byte ranges, head, delete, list in pages), kept in memory. It checks every request's signature with its own copy of
 * the signing rules, and a stored file's bytes against the sha-256 the request was signed with, as a real store does.
 * Its server runs in a thread of its own (s3-stand-in-worker.mjs), so it answers while a test waits for a request.
 */
export interface StandIn {
  endpoint: string;
  bucket: string;
  keyId: string;
  secret: string;
  /** Every key held, sorted. */
  keys(): Promise<string[]>;
  get(key: string): Promise<Buffer | null>;
  /** Hold `data` as the key's object; `bare`: with no sha-256 recorded with it (as another tool might store it). */
  set(key: string, data: Buffer, bare?: boolean): Promise<void>;
  /**
   * What it does with a sha-256 checksum sent with a PUT: "keep" (the default) checks the bytes against it and gives it
   * back when asked, as a store that keeps checksums; "none" gives none back; "wrong" gives back another one.
   */
  checksums(mode: "keep" | "none" | "wrong"): Promise<void>;
  /** The type a key's object was stored with (its Content-Type), or null. */
  type(key: string): Promise<string | null>;
  /** GETs of the key answer slowly: 256 KiB, then a pause of `ms`, and so on (0: at once again). */
  slow(key: string, ms: number): Promise<void>;
  /** After a HEAD that finds nothing, the connection is closed as the next request arrives on it (as some stores close it). */
  closeAfterNotFound(on: boolean): Promise<void>;
  /** How many connections were opened to it so far. */
  connections(): Promise<number>;
  remove(key: string): Promise<void>;
  /** The held bytes of a key change; what the store says about them (size, sha-256) stays. */
  rot(key: string): Promise<void>;
  /** Every request answered, in order. */
  requests(): Promise<{ method: string; key: string | null; status: number }[]>;
  clearRequests(): Promise<void>;
  /** The next `times` requests that match (any method or key when left out) are answered with `status`. */
  fail(rule: { method?: string; key?: string | null; status: number; times?: number }): Promise<void>;
  clearFails(): Promise<void>;
  /**
   * The next `times` requests that match (any method or key when left out) are received in full and then held: not
   * applied and not answered until `release()`. A request that is on its way while other things happen. With
   * `answer`, the request is applied at once and only its answer is held: one whose answer is on its way back.
   */
  hold(rule: { method?: string; key?: string | null; times?: number; answer?: boolean }): Promise<void>;
  /** How many requests are held now. */
  holding(): Promise<number>;
  /** Let every held request go on, and hold no more. */
  release(): Promise<void>;
  /** A key stored from now on is held changed, and the store says so (its size and sha-256 are of what it holds). */
  damage(key: string, on?: boolean): Promise<void>;
  pageSize(n: number): Promise<void>;
  /** Point the app's connection at this stand-in. */
  connect(): void;
  close(): Promise<void>;
}

export async function startS3StandIn(o: { bucket?: string; pageSize?: number } = {}): Promise<StandIn> {
  const bucket = o.bucket ?? "fuobe-test";
  const keyId = `test-key-${crypto.randomBytes(4).toString("hex")}`;
  const secret = crypto.randomBytes(24).toString("base64url");
  const worker = new Worker(path.join(__dirname, "s3-stand-in-worker.mjs"), { workerData: { bucket, keyId, secret, pageSize: o.pageSize ?? 1000 } });
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let seq = 0;
  const port = await new Promise<number>((resolve, reject) => {
    worker.once("error", reject);
    worker.on("message", (m: { ready?: number; id?: number; result?: unknown; error?: string }) => {
      if (m.ready) return resolve(m.ready);
      const w = waiting.get(m.id!);
      waiting.delete(m.id!);
      if (m.error) w?.reject(new Error(m.error));
      else w?.resolve(m.result);
    });
  });
  const call = <T>(name: string, ...args: unknown[]) =>
    new Promise<T>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id, call: name, args });
    });
  const endpoint = `http://127.0.0.1:${port}`;
  return {
    endpoint,
    bucket,
    keyId,
    secret,
    keys: () => call("keys"),
    get: async (key) => {
      const data = await call<Uint8Array | null>("get", key);
      return data ? Buffer.from(data) : null;
    },
    set: (key, data, bare) => call("set", key, new Uint8Array(data), !!bare),
    checksums: (mode) => call("checksums", mode),
    type: (key) => call("type", key),
    slow: (key, ms) => call("slow", key, ms),
    closeAfterNotFound: (on) => call("closeAfterNotFound", on),
    connections: () => call("connections"),
    remove: (key) => call("remove", key),
    rot: (key) => call("rot", key),
    requests: () => call("requests"),
    clearRequests: () => call("clearRequests"),
    fail: (rule) => call("fail", rule),
    clearFails: () => call("clearFails"),
    hold: (rule) => call("hold", rule),
    holding: () => call("holding"),
    release: () => call("release"),
    damage: (key, on = true) => call("damage", key, on),
    pageSize: (n) => call("pageSize", n),
    connect() {
      Object.assign(process.env, { FUOBE_S3_ENDPOINT: endpoint, FUOBE_S3_BUCKET: bucket, FUOBE_S3_KEY_ID: keyId, FUOBE_S3_SECRET: secret });
      delete process.env.FUOBE_S3_REGION;
    },
    close: async () => {
      await call("close").catch(() => {});
      await worker.terminate();
    },
  };
}
