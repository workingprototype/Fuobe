import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startS3StandIn, type StandIn } from "./helpers/s3-stand-in";
import { tempDir } from "./helpers/temp-dir";

const dir = tempDir("fuobe-s3-client-");
const s3 = await import("@/server/s3");
const { requestSync } = await import("@/server/sync-http");

const sha = (d: Buffer | string) => crypto.createHash("sha256").update(d).digest("hex");
const read = async (stream: NodeJS.ReadableStream) => {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
};

let store: StandIn;
let cfg: NonNullable<ReturnType<typeof s3.s3Config>>;

beforeAll(async () => {
  store = await startS3StandIn({ pageSize: 3 });
  store.connect();
  cfg = s3.s3Config()!;
});
afterAll(() => store.close());

describe("request signing", () => {
  it("gives the signature of the scheme's published worked example", () => {
    // Signature Version 4's documented example: GET /test.txt, bytes 0-9, on 24 May 2013 (example credentials).
    const headers = s3.signedHeaders({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      headers: { range: "bytes=0-9" },
      payloadSha256: s3.EMPTY_SHA256,
      region: "us-east-1",
      keyId: "AKIAIOSFODNN7EXAMPLE",
      secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(headers.Authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(headers["x-amz-date"]).toBe("20130524T000000Z");
    expect(headers).not.toHaveProperty("host");
  });

  it("signs a listing's query in the published example's way", () => {
    const headers = s3.signedHeaders({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/",
      query: { prefix: "J", "max-keys": "2" },
      payloadSha256: s3.EMPTY_SHA256,
      region: "us-east-1",
      keyId: "AKIAIOSFODNN7EXAMPLE",
      secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(headers.Authorization).toMatch(/Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  });
});

describe("the connection", () => {
  it("is ready only with an endpoint, a bucket, a key id and a secret, over https or on this computer", () => {
    expect(s3.s3Config()).toMatchObject({ endpoint: store.endpoint, bucket: store.bucket, region: "us-east-1" });
    const keep = { ...process.env };
    try {
      delete process.env.FUOBE_S3_SECRET;
      expect(s3.s3Config()).toBeNull();
      expect(s3.s3Summary()).toMatchObject({ ready: false, secretSet: false });
      process.env.FUOBE_S3_SECRET = store.secret;
      process.env.FUOBE_S3_ENDPOINT = "http://storage.example.com";
      expect(s3.s3Config()).toBeNull();
      expect(s3.s3Summary().problem).toMatch(/https/);
      process.env.FUOBE_S3_ENDPOINT = "https://storage.example.com/";
      expect(s3.s3Config()?.endpoint).toBe("https://storage.example.com");
    } finally {
      Object.assign(process.env, keep);
    }
  });

  it("never shows the secret: only that it is set", () => {
    const summary = s3.s3Summary();
    expect(summary).toMatchObject({ ready: true, secretSet: true, keyId: store.keyId });
    expect(JSON.stringify(summary)).not.toContain(store.secret);
  });
});

describe("the calls", () => {
  it("stores, reads (whole and by range), looks up, lists in pages and deletes", async () => {
    const data = crypto.randomBytes(5000);
    await s3.putObject(cfg, "outputs/2026-01-02/a b+c.png", { data }, sha(data));
    expect((await store.get("outputs/2026-01-02/a b+c.png"))?.equals(data)).toBe(true);
    const head = await s3.headObject(cfg, "outputs/2026-01-02/a b+c.png");
    expect(head).toMatchObject({ size: 5000, sha256: sha(data) });
    const whole = await s3.getObject(cfg, "outputs/2026-01-02/a b+c.png");
    expect((await read(whole!.stream)).equals(data)).toBe(true);
    const part = await s3.getObject(cfg, "outputs/2026-01-02/a b+c.png", { start: 10, end: 19 });
    expect(part!.facts.size).toBe(5000);
    expect((await read(part!.stream)).equals(data.subarray(10, 20))).toBe(true);
    expect(await s3.headObject(cfg, "outputs/none.png")).toBeNull();
    expect(await s3.getObject(cfg, "outputs/none.png")).toBeNull();
    for (let i = 0; i < 7; i++) await s3.putObject(cfg, `uploads/2026-01-02/f${i}.txt`, { data: Buffer.from(`f${i}`) }, sha(`f${i}`));
    const keys: string[] = [];
    for await (const o of s3.listObjects(cfg)) keys.push(o.key);
    expect(keys).toHaveLength(8);
    // 8 objects, 3 a page.
    expect((await store.requests()).filter((r) => r.method === "GET" && r.key === null)).toHaveLength(3);
    const uploads: string[] = [];
    for await (const o of s3.listObjects(cfg, "uploads/")) uploads.push(o.key);
    expect(uploads).toHaveLength(7);
    await s3.deleteObject(cfg, "outputs/2026-01-02/a b+c.png");
    await s3.deleteObject(cfg, "outputs/2026-01-02/a b+c.png");
    expect(await store.get("outputs/2026-01-02/a b+c.png")).toBeNull();
  });

  it("sends a file from the disk as it is", async () => {
    const file = path.join(dir, "big.bin");
    const data = crypto.randomBytes(300_000);
    fs.writeFileSync(file, data);
    await s3.putObject(cfg, "uploads/big.bin", { file, size: data.length }, sha(data));
    expect((await store.get("uploads/big.bin"))?.equals(data)).toBe(true);
  });

  it("is refused with another secret, and with bytes that aren't the ones signed", async () => {
    await expect(s3.putObject({ ...cfg, secret: "another" }, "uploads/x.txt", { data: Buffer.from("x") }, sha("x"))).rejects.toThrow(/403 \(SignatureDoesNotMatch\)/);
    const refused = (await s3.putObject(cfg, "uploads/x.txt", { data: Buffer.from("x") }, sha("y")).then(() => null, (e: Error) => e))!;
    expect(refused.message).toMatch(/400 \(XAmzContentSHA256Mismatch\)/);
    expect(refused.message).not.toContain(store.secret);
    expect(await store.get("uploads/x.txt")).toBeNull();
  });

  it("answers a request sent and waited for at once", async () => {
    const data = Buffer.from("0123456789abcdef");
    await s3.putObject(cfg, "uploads/sync.txt", { data }, sha(data));
    const a = requestSync(s3.prepare(cfg, "GET", "uploads/sync.txt", { headers: { range: "bytes=4-7" } }));
    expect(a.status).toBe(206);
    expect(a.body.toString()).toBe("4567");
    expect(requestSync(s3.prepare(cfg, "GET", "uploads/none.txt")).status).toBe(404);
    expect(() => requestSync({ url: "http://127.0.0.1:9/x", method: "GET", headers: {} }, { timeoutMs: 2000 })).toThrow(/reached|in time/);
  });

  it("sends requests that are waited for from one thread that stays, over a connection it keeps", async () => {
    const data = Buffer.from("kept");
    await s3.putObject(cfg, "uploads/kept.txt", { data }, sha(data));
    requestSync(s3.prepare(cfg, "GET", "uploads/kept.txt"));
    const worker = globalThis.__fuobeSyncHttp?.worker;
    expect(worker).toBeTruthy();
    const before = await store.connections();
    for (let i = 0; i < 20; i++) expect(requestSync(s3.prepare(cfg, "GET", "uploads/kept.txt", { headers: { range: `bytes=${i % 4}-3` } })).body.toString()).toBe("kept".slice(i % 4));
    expect(globalThis.__fuobeSyncHttp?.worker).toBe(worker);
    expect(await store.connections()).toBe(before);
  });

  it("sends a request once more on a new connection when the store closed the kept one after a \"not found\"", async () => {
    const data = Buffer.from("still here");
    await s3.putObject(cfg, "uploads/here.txt", { data }, sha(data));
    await store.closeAfterNotFound(true);
    try {
      for (let i = 0; i < 15; i++) {
        expect(requestSync(s3.prepare(cfg, "HEAD", "uploads/gone.txt")).status).toBe(404);
        expect(requestSync(s3.prepare(cfg, "GET", "uploads/here.txt")).body.toString()).toBe("still here");
        expect(await s3.headObject(cfg, "uploads/gone.txt")).toBeNull();
        expect((await s3.headObject(cfg, "uploads/here.txt"))?.size).toBe(data.length);
        expect(await read((await s3.getObject(cfg, "uploads/here.txt"))!.stream)).toEqual(data);
      }
    } finally {
      await store.closeAfterNotFound(false);
    }
  });
});
