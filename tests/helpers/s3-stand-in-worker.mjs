// The S3 stand-in's server (see s3-stand-in.ts). It runs in a thread of its own, so it also answers while the test's
// thread waits for a request (the storage layer's reads that are waited for at once).
import crypto from "node:crypto";
import http from "node:http";
import { parentPort, workerData } from "node:worker_threads";

const { bucket, keyId, secret } = workerData;
let pageSize = workerData.pageSize;
/** key → { data: Buffer, sha256: string | null, mtime: Date } */
const objects = new Map();
let requests = [];
/** Answers forced on coming requests: { method?, key?, status, times }. */
let forced = [];
/** Coming requests to hold: { method?, key?, times, answer? }; and the ones held now. */
let holds = [];
let held = [];
const damage = new Set();

const sha256 = (d) => crypto.createHash("sha256").update(d).digest("hex");
const hmac = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Whether a request's Authorization header is the signature its own headers and the secret give. */
function signed(req, url) {
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request,\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-f]{64})$/.exec(String(req.headers.authorization ?? ""));
  if (!m || m[1] !== keyId) return false;
  const [, , day, region, names, signature] = m;
  const amzDate = String(req.headers["x-amz-date"] ?? "");
  const at = Date.parse(amzDate.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
  if (!amzDate.startsWith(day) || !(Math.abs(at - Date.now()) < 15 * 60_000)) return false;
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const headers = names.split(";");
  if (!headers.includes("host") || !headers.includes("x-amz-content-sha256")) return false;
  const canonical = [req.method, url.pathname, query, ...headers.map((h) => `${h}:${String(req.headers[h] ?? "").trim()}`), "", names, String(req.headers["x-amz-content-sha256"])].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, `${day}/${region}/s3/aws4_request`, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), "s3"), "aws4_request");
  return crypto.createHmac("sha256", key).update(toSign).digest("hex") === signature;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://stand-in");
  const parts = url.pathname.split("/").slice(1);
  const key = parts.length > 1 ? parts.slice(1).map(decodeURIComponent).join("/") : null;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const hold = holds.find((h) => h.times > 0 && (!h.method || h.method === req.method) && (h.key === undefined || h.key === key));
  if (hold) hold.times--;
  const answer = async (status, headers = {}, data = "") => {
    requests.push({ method: req.method, key, status });
    // Applied, with its answer held back until it is let go.
    if (hold?.answer) await new Promise((go) => held.push(go));
    res.writeHead(status, headers);
    res.end(req.method === "HEAD" ? undefined : data);
  };
  const refuse = (status, code) => answer(status, { "content-type": "application/xml" }, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code></Error>`);
  // Received in full, and not applied or answered until it is let go.
  if (hold && !hold.answer) await new Promise((go) => held.push(go));
  const rule = forced.find((f) => f.times > 0 && (!f.method || f.method === req.method) && (f.key === undefined || f.key === key));
  if (rule) {
    rule.times--;
    return refuse(rule.status, rule.status === 503 ? "ServiceUnavailable" : "InternalError");
  }
  if (decodeURIComponent(parts[0] ?? "") !== bucket) return refuse(404, "NoSuchBucket");
  if (!signed(req, url)) return refuse(403, "SignatureDoesNotMatch");
  if (key === null) {
    if (req.method !== "GET" || url.searchParams.get("list-type") !== "2") return refuse(400, "InvalidRequest");
    const prefix = url.searchParams.get("prefix") ?? "";
    const after = url.searchParams.get("continuation-token") ?? "";
    const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && k > after).sort();
    const page = keys.slice(0, pageSize);
    const more = keys.length > page.length;
    const rows = page.map((k) => `<Contents><Key>${xml(k)}</Key><LastModified>${objects.get(k).mtime.toISOString()}</LastModified><Size>${objects.get(k).data.length}</Size></Contents>`).join("");
    return answer(200, { "content-type": "application/xml" }, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${rows}${more ? `<NextContinuationToken>${xml(page[page.length - 1])}</NextContinuationToken>` : ""}</ListBucketResult>`);
  }
  if (req.method === "PUT") {
    if (String(req.headers["x-amz-content-sha256"]) !== sha256(body)) return refuse(400, "XAmzContentSHA256Mismatch");
    const meta = String(req.headers["x-amz-meta-sha256"] ?? "");
    // A damaged key: the same size with its first byte changed, and the sha-256 of what is really held.
    const data = damage.has(key) && body.length ? Buffer.concat([Buffer.from([body[0] ^ 0xff]), body.subarray(1)]) : body;
    objects.set(key, { data, sha256: data === body ? meta || null : sha256(data), mtime: new Date() });
    return answer(200, { etag: `"${crypto.createHash("md5").update(body).digest("hex")}"` });
  }
  if (req.method === "DELETE") {
    objects.delete(key);
    return answer(204);
  }
  const obj = objects.get(key);
  if (!obj) return req.method === "HEAD" ? answer(404) : refuse(404, "NoSuchKey");
  const base = { "last-modified": obj.mtime.toUTCString(), "accept-ranges": "bytes", ...(obj.sha256 && { "x-amz-meta-sha256": obj.sha256 }) };
  if (req.method === "HEAD") return answer(200, { ...base, "content-length": obj.data.length });
  if (req.method !== "GET") return refuse(405, "MethodNotAllowed");
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), obj.data.length - 1) : obj.data.length - 1;
    if (start >= obj.data.length) return refuse(416, "InvalidRange");
    return answer(206, { ...base, "content-range": `bytes ${start}-${end}/${obj.data.length}`, "content-length": end - start + 1 }, obj.data.subarray(start, end + 1));
  }
  return answer(200, { ...base, "content-length": obj.data.length }, obj.data);
});

const calls = {
  keys: () => [...objects.keys()].sort(),
  get: (key) => {
    const o = objects.get(key);
    return o ? new Uint8Array(o.data) : null;
  },
  set: (key, data) => void objects.set(key, { data: Buffer.from(data), sha256: sha256(Buffer.from(data)), mtime: new Date() }),
  // Changes what is held without changing what the store says about it (bytes that went bad at rest).
  rot: (key) => {
    const o = objects.get(key);
    if (o && o.data.length) o.data = Buffer.concat([Buffer.from([o.data[0] ^ 0xff]), o.data.subarray(1)]);
  },
  remove: (key) => void objects.delete(key),
  requests: () => requests,
  clearRequests: () => void (requests = []),
  fail: (rule) => void forced.push({ times: 1, ...rule }),
  clearFails: () => void (forced = []),
  hold: (rule) => void holds.push({ times: 1, ...rule }),
  holding: () => held.length,
  release: () => {
    holds = [];
    for (const go of held.splice(0)) go();
  },
  damage: (key, on) => void (on ? damage.add(key) : damage.delete(key)),
  pageSize: (n) => void (pageSize = n),
  close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
};

parentPort.on("message", async ({ id, call, args }) => {
  try {
    parentPort.postMessage({ id, result: await calls[call](...args) });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e) });
  }
});

server.listen(0, "127.0.0.1", () => parentPort.postMessage({ ready: server.address().port }));
