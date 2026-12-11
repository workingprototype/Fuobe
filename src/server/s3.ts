import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

/**
 * S3-compatible storage over HTTPS with signed requests (Signature Version 4): the few calls the storage layer uses
 * (put, get with byte ranges, head, delete, list). Path-style addresses (<endpoint>/<bucket>/<key>), so one form works
 * with every S3-compatible store.
 */

export interface S3Config {
  /** The store's address, such as https://storage.example.com (http only for a store on this computer). */
  endpoint: string;
  bucket: string;
  keyId: string;
  secret: string;
  region: string;
}

export class S3Error extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/** Why an endpoint can't be used, or null: https, or http for a store on this computer only. */
export function endpointProblem(endpoint: string): string | null {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return "FUOBE_S3_ENDPOINT must be an address such as https://storage.example.com";
  }
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:" && LOOPBACK.test(u.hostname)) return null;
  return "FUOBE_S3_ENDPOINT must start with https://";
}

/** The connection from the environment: null until the endpoint, the bucket, the key id and the secret are all set. */
export function s3Config(): S3Config | null {
  const endpoint = process.env.FUOBE_S3_ENDPOINT?.trim().replace(/\/+$/, "");
  const bucket = process.env.FUOBE_S3_BUCKET?.trim();
  const keyId = process.env.FUOBE_S3_KEY_ID?.trim();
  const secret = process.env.FUOBE_S3_SECRET?.trim();
  if (!endpoint || !bucket || !keyId || !secret) return null;
  if (endpointProblem(endpoint)) return null;
  return { endpoint, bucket, keyId, secret, region: process.env.FUOBE_S3_REGION?.trim() || "us-east-1" };
}

/** What Settings and the command line show of the connection: never the secret, only that it is set. */
export function s3Summary(): { ready: boolean; endpoint: string | null; bucket: string | null; keyId: string | null; secretSet: boolean; problem: string | null } {
  const endpoint = process.env.FUOBE_S3_ENDPOINT?.trim().replace(/\/+$/, "") || null;
  const bucket = process.env.FUOBE_S3_BUCKET?.trim() || null;
  const keyId = process.env.FUOBE_S3_KEY_ID?.trim() || null;
  const secretSet = !!process.env.FUOBE_S3_SECRET?.trim();
  const problem = endpoint ? endpointProblem(endpoint) : null;
  return { ready: !!s3Config(), endpoint, bucket, keyId, secretSet, problem };
}

const sha256 = (data: crypto.BinaryLike) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac("sha256", key).update(data).digest();
export const EMPTY_SHA256 = sha256("");

/** RFC 3986 encoding, as the signature wants it. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  host: string;
  /** The path as sent, each part already encoded. */
  path: string;
  query?: Record<string, string>;
  /** The headers to sign, besides host: lowercase names. x-amz-date and x-amz-content-sha256 are added. */
  headers?: Record<string, string>;
  payloadSha256: string;
  region: string;
  keyId: string;
  secret: string;
  now?: Date;
}

/** The headers a signed request is sent with (the given ones, the date, the payload's sha-256 and Authorization). */
export function signedHeaders(input: SignInput): Record<string, string> {
  const amzDate = (input.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...input.headers, host: input.host, "x-amz-content-sha256": input.payloadSha256, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const query = Object.entries(input.query ?? {})
    .map(([k, v]) => [enc(k), enc(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [input.method, input.path, query, ...names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, " ")}`), "", names.join(";"), input.payloadSha256].join("\n");
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secret}`, day), input.region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  const { host: _host, ...sent } = headers;
  void _host;
  return { ...sent, Authorization: `AWS4-HMAC-SHA256 Credential=${input.keyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}` };
}

export interface PreparedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}

/** A signed request for an object (or, with no key, for the bucket), ready to send. */
export function prepare(cfg: S3Config, method: string, key: string | null, o: { query?: Record<string, string>; headers?: Record<string, string>; payloadSha256?: string } = {}): PreparedRequest {
  const base = new URL(cfg.endpoint);
  const path = `${base.pathname.replace(/\/+$/, "")}/${enc(cfg.bucket)}${key === null ? "" : `/${key.split("/").map(enc).join("/")}`}`;
  const headers = signedHeaders({ method, host: base.host, path, query: o.query, headers: o.headers, payloadSha256: o.payloadSha256 ?? EMPTY_SHA256, region: cfg.region, keyId: cfg.keyId, secret: cfg.secret });
  const query = Object.entries(o.query ?? {})
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .join("&");
  return { url: `${base.protocol}//${base.host}${path}${query ? `?${query}` : ""}`, method, headers };
}

const TIMEOUT_MS = 60_000;

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
}

/** An error that means a kept connection was closed by the store before the request went out on it. */
const closedUnder = (out: http.ClientRequest, e: NodeJS.ErrnoException) => out.reusedSocket && (e.code === "ECONNRESET" || e.code === "EPIPE" || e.message === "socket hang up");

/**
 * Send a prepared request; `body` is a buffer or a file's stream of `length` bytes (`open` gives a new stream each
 * time). Answers once the headers are in. A request that went out on a kept connection the store had closed meanwhile
 * (some stores close it after a "not found") is sent once more, on a new connection.
 */
async function send(req: PreparedRequest, body?: { data: Buffer } | { open: () => Readable; length: number }): Promise<Answer> {
  try {
    return await sendOnce(req, body);
  } catch (e) {
    if (!(e instanceof ClosedUnder)) throw e;
    return sendOnce(req, body);
  }
}

class ClosedUnder extends Error {}

function sendOnce(req: PreparedRequest, body?: { data: Buffer } | { open: () => Readable; length: number }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const u = new URL(req.url);
    const headers: Record<string, string> = { ...req.headers };
    if (body) headers["Content-Length"] = String("data" in body ? body.data.length : body.length);
    let answered = false;
    const out = (u.protocol === "https:" ? https : http).request(u, { method: req.method, headers }, (res) => {
      answered = true;
      // From here the reader sets the pace: a reader that waits (a paused clip, a slow download) is no silence of
      // the storage. Only a body that stops arriving while its reader waits for more is ended.
      out.setTimeout(0);
      let seen = res.socket?.bytesRead ?? 0;
      let at = Date.now();
      const watch = setInterval(() => {
        const now = res.socket?.bytesRead ?? 0;
        if (now !== seen || res.readableLength > 0) {
          seen = now;
          at = Date.now();
        } else if (Date.now() - at >= TIMEOUT_MS) res.destroy(new Error("The storage stopped sending"));
      }, 5000);
      watch.unref();
      res.once("close", () => clearInterval(watch));
      resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res });
    });
    out.setTimeout(TIMEOUT_MS, () => out.destroy(new Error("The storage didn't answer in time")));
    out.on("error", (e: NodeJS.ErrnoException) => reject(!answered && closedUnder(out, e) ? new ClosedUnder(e.message) : e));
    if (!body) out.end();
    else if ("data" in body) out.end(body.data);
    else {
      const file = body.open();
      file.on("error", (e) => out.destroy(e));
      // However the request ends (an error, no answer in time, an early answer), the file is closed.
      out.on("close", () => file.destroy());
      file.pipe(out);
    }
  });
}

async function drain(body: http.IncomingMessage, max = 64 * 1024): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    if (size < max) parts.push(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return Buffer.concat(parts).toString("utf8").slice(0, max);
}

/** The store's own words for a refusal (its error code), never a header or a key. */
async function refusal(what: string, a: Answer): Promise<S3Error> {
  const text = await drain(a.body).catch(() => "");
  const code = /<Code>([^<]{1,80})<\/Code>/.exec(text)?.[1];
  return new S3Error(`${what}: the storage answered ${a.status}${code ? ` (${code})` : ""}`, a.status);
}

export interface ObjectFacts {
  size: number;
  mtimeMs: number;
  /** The sha-256 recorded with the object when Fuobe stored it (what Fuobe said of it). */
  sha256: string | null;
  /**
   * The sha-256 the store worked out itself from the bytes it received (x-amz-checksum-sha256), in hex; null when the
   * store gave none (it wasn't asked, it keeps none, or the object was stored without one).
   */
  checksum: string | null;
}

/** A whole-object sha-256 checksum as a store gives it (base64 of 32 bytes; a checksum of parts, "…-N", is not one), in hex. */
function checksumOf(v: unknown): string | null {
  const s = String(v ?? "");
  if (!/^[A-Za-z0-9+/]{43}=$/.test(s)) return null;
  const hex = Buffer.from(s, "base64").toString("hex");
  return hex.length === 64 ? hex : null;
}

const factsOf = (h: http.IncomingHttpHeaders, size?: number): ObjectFacts => ({
  size: size ?? Number(h["content-length"] ?? 0),
  mtimeMs: Date.parse(String(h["last-modified"] ?? "")) || 0,
  sha256: /^[0-9a-f]{64}$/.test(String(h["x-amz-meta-sha256"] ?? "")) ? String(h["x-amz-meta-sha256"]) : null,
  checksum: checksumOf(h["x-amz-checksum-sha256"]),
});

/**
 * Store an object, with its type (served as that if the bucket is ever served or browsed directly). The bytes are sent
 * with their sha-256 three ways: as the signed payload hash and as x-amz-checksum-sha256 (a store checks the bytes it
 * receives against these and refuses others; one that keeps the checksum gives it back on a HEAD that asks for it), and
 * as x-amz-meta-sha256 (kept with the object as Fuobe's own note).
 */
export async function putObject(cfg: S3Config, key: string, body: { data: Buffer } | { file: string; size: number }, sha: string, contentType = "application/octet-stream"): Promise<void> {
  const req = prepare(cfg, "PUT", key, { payloadSha256: sha, headers: { "content-type": contentType, "x-amz-checksum-sha256": Buffer.from(sha, "hex").toString("base64"), "x-amz-meta-sha256": sha } });
  // A file is sent as the `size` bytes it was hashed as, never more.
  const a = await send(req, "data" in body ? body : body.size === 0 ? { data: Buffer.alloc(0) } : { open: () => fs.createReadStream(body.file, { start: 0, end: body.size - 1 }), length: body.size });
  if (a.status < 200 || a.status >= 300) throw await refusal("Storing a file", a);
  await drain(a.body);
}

/**
 * An object's size, time and recorded sha-256, or null when there is none. `checksum`: the store is asked for the
 * sha-256 it worked out itself as well (x-amz-checksum-mode: ENABLED).
 */
export async function headObject(cfg: S3Config, key: string, o: { checksum?: boolean } = {}): Promise<ObjectFacts | null> {
  const a = await send(prepare(cfg, "HEAD", key, o.checksum ? { headers: { "x-amz-checksum-mode": "ENABLED" } } : {}));
  await drain(a.body);
  if (a.status === 404) return null;
  if (a.status < 200 || a.status >= 300) throw new S3Error(`Looking up a file: the storage answered ${a.status}`, a.status);
  return factsOf(a.headers);
}

/** An object's bytes (or a range of them) as a stream, with its facts; null when there is none. */
export async function getObject(cfg: S3Config, key: string, range?: { start: number; end: number }): Promise<{ stream: Readable; facts: ObjectFacts } | null> {
  const a = await send(prepare(cfg, "GET", key, range ? { headers: { range: `bytes=${range.start}-${range.end}` } } : {}));
  if (a.status === 404) {
    await drain(a.body);
    return null;
  }
  if (a.status !== 200 && a.status !== 206) throw await refusal("Reading a file", a);
  const total = /\/(\d+)$/.exec(String(a.headers["content-range"] ?? ""))?.[1];
  return { stream: a.body, facts: factsOf(a.headers, total ? Number(total) : undefined) };
}

/** Delete an object. One that is already gone is fine. */
export async function deleteObject(cfg: S3Config, key: string): Promise<void> {
  const a = await send(prepare(cfg, "DELETE", key));
  if (a.status !== 404 && (a.status < 200 || a.status >= 300)) throw await refusal("Deleting a file", a);
  await drain(a.body);
}

const unxml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_m, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e.toLowerCase()] ?? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))));

/** Every object of the bucket, a page (up to 1000) at a time. */
export async function* listObjects(cfg: S3Config, prefix = ""): AsyncGenerator<{ key: string; size: number; mtimeMs: number }> {
  let token: string | undefined;
  do {
    const query: Record<string, string> = { "list-type": "2", ...(prefix && { prefix }), ...(token && { "continuation-token": token }) };
    const a = await send(prepare(cfg, "GET", null, { query }));
    if (a.status !== 200) throw await refusal("Listing the files", a);
    const xml = await drain(a.body, 16 * 1024 * 1024);
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1];
      if (key === undefined) continue;
      yield { key: unxml(key), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? 0), mtimeMs: Date.parse(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1])?.[1] ?? "") || 0 };
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || undefined : undefined;
  } while (token);
}
