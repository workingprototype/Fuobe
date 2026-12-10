// The studio's second address (docs/gpu-workers.md, "A second address for the studio"): worker.json `studioDirect`, a
// way to the same studio by another network path. The worker calls its main address. When that can't be reached a few
// times in a short while (a call that never connects, fails on the network, or takes too long: what makes the log say
// "Can't reach the studio"), every later call to the studio goes to the second address instead, with the certificate
// there checked against its name (and its own authority, when worker.json names one), and this PC's own certificate
// shown when worker.json names one. After a while it tries the main address again, and it goes back to it
// once that answers well. Calls to any other address never change. Without a second address, the worker's calls are
// exactly as before: no new code is in their way.
import { createPrivateKey, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";

export const DIRECT = {
  /** This many misses of the address in use within windowMs make the worker change address. */
  misses: 3,
  windowMs: 2 * 60_000,
  /** How long it stays on the second address before it tries the main one again (and again after each failed try). */
  backAfterMs: 30 * 60_000,
  /** A try of the main address: `probes` reads in a row, each answered (2xx) within probeMs, probeGapMs apart. */
  probes: 3,
  probeMs: 5_000,
  probeGapMs: 1_000,
  /** While the second address fails too: the soonest it tries the main address again after its last try. */
  retryMainMs: 60_000,
  /** A connection to the second address that isn't open within this long fails, as fetch's own does. */
  connectMs: 10_000,
  /** A call to the second address with nothing sent or received for this long fails, as fetch's own does. */
  idleMs: 300_000,
};

/** The read a try of the main address makes: open to anyone, answers at once, changes nothing. */
const PROBE_PATH = "/api/version";

/** A host name as a certificate names it: letters, digits and hyphens, with at least one dot; never an IP address. */
const DNS_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** The files `studioDirect` may name: the authority its certificate comes from, and this PC's own certificate and key. */
const TLS_FILES = ["ca", "cert", "key"];

/**
 * worker.json `studioDirect`, checked: `{ url, servername, tls }` (url without a trailing slash; tls: the files' contents,
 * `{ ca?, cert?, key? }`), null when it isn't set, or `{ problem }` when it can't be used. `url` is an https:// address
 * with a port at most (no path, no user name). Its certificate must be valid for `servername`: by default, the main
 * address's name. `ca`: the only authority that certificate may come from (without it, the ones Node trusts). `cert` and
 * `key`: this PC's own certificate, for an address that asks for one. Paths are read once, at start; a relative one is
 * from the worker's home folder (`o.home`). Nothing in them is ever logged.
 *
 * @param {unknown} value
 * @param {string} site
 * @param {{ home?: string, read?: (file: string) => Buffer, now?: () => number }} [o]
 */
export function directOf(value, site, o = {}) {
  if (value === undefined || value === null) return null;
  const no = (why) => ({ problem: `studioDirect in worker.json ${why}` });
  if (typeof value !== "object" || Array.isArray(value)) return no('should be { "url": "https://…", "servername": "…" }');
  /** @type {{ ca?: Buffer, cert?: Buffer, key?: Buffer }} */
  const tls = {};
  for (const k of TLS_FILES) {
    const p = value[k];
    if (p === undefined || p === null || p === "") continue;
    if (typeof p !== "string") return no(`has ${k} that isn't the path of a file`);
    const file = path.resolve(o.home ?? process.cwd(), p);
    try {
      tls[k] = (o.read ?? fs.readFileSync)(file);
    } catch (e) {
      return no(`has ${k} "${file}", which can't be read (${e?.code ?? "unknown"})`);
    }
  }
  if (!tls.cert !== !tls.key) return no("needs cert and key together: this PC's certificate and its key");
  try {
    if (tls.ca) new X509Certificate(tls.ca);
  } catch {
    return no("has ca that isn't a certificate (PEM)");
  }
  if (tls.cert) {
    let cert;
    try {
      cert = new X509Certificate(tls.cert);
    } catch {
      return no("has cert that isn't a certificate (PEM)");
    }
    try {
      if (!cert.checkPrivateKey(createPrivateKey(tls.key))) return no("has cert and key that don't belong together");
    } catch {
      return no("has key that isn't a private key (PEM, without a passphrase)");
    }
    if (Date.parse(cert.validTo) <= (o.now ?? Date.now)()) return no(`has cert that ended on ${new Date(cert.validTo).toISOString().slice(0, 10)}`);
  }
  let u;
  try {
    u = new URL(String(value.url ?? ""));
  } catch {
    return no("has no web address in url");
  }
  if (u.protocol !== "https:") return no("must start with https://");
  if (u.username || u.password || u.pathname !== "/" || u.search || u.hash) return no("must be an address and a port only, like https://203.0.113.7:8443");
  let name = value.servername;
  if (name === undefined || name === null || name === "") {
    try {
      name = new URL(String(site)).hostname;
    } catch {
      name = "";
    }
  }
  name = String(name).toLowerCase();
  if (!DNS_NAME.test(name) || IPV4.test(name)) return no("needs servername: the name its certificate there is made for");
  return { url: u.origin, servername: name, tls };
}

const fetchFailed = (cause) => Object.assign(new TypeError("fetch failed"), { cause });
const coded = (message, code) => Object.assign(new Error(message), { code });
/** Answers that never have a body. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);
/** Methods that always send a length, as fetch does (0 for no body). */
const SENDS_LENGTH = new Set(["POST", "PUT", "PATCH"]);
/** Methods whose call may go again when a kept connection drops it: they do the same however often they arrive. */
const SAME_TWICE = new Set(["GET", "HEAD", "PUT"]);

/**
 * fetch() to an HTTPS address, with the certificate checked against `servername`, never against the address: it goes as
 * the TLS name (SNI) and as the Host header, and the certificate must be valid for it and come from a certificate
 * authority this Node trusts, or from `ca` when it is given (then from that one only; never a way to skip the check).
 * `cert` and `key`: this PC's own certificate, for an address that asks for one. The answer is a fetch Response;
 * failures are thrown as fetch throws them ("fetch failed", the reason in `cause`). Connections are kept open between
 * calls. `close()` ends them.
 *
 * @param {{ servername: string, ca?: string | Buffer | (string | Buffer)[], cert?: string | Buffer, key?: string | Buffer, connectMs?: number, idleMs?: number }} o
 */
export function tlsFetch(o) {
  const connectMs = o.connectMs ?? DIRECT.connectMs;
  const idleMs = o.idleMs ?? DIRECT.idleMs;
  // Connections stay open between calls (a worker beats every 5 to 10 s), and an idle one closes after 20 s, before the
  // far end closes it.
  const agent = new https.Agent({ keepAlive: true, maxSockets: 16, timeout: 20_000, ...(o.ca && { ca: o.ca }), ...(o.cert && o.key && { cert: o.cert, key: o.key }) });

  /**
   * One try. `again`: a call that a kept connection the far end had closed never delivered may go once more, on a new
   * one; only a call that does the same however often it arrives (GET, HEAD, PUT), never a POST.
   */
  const send = (u, method, headers, body, signal, again) =>
    new Promise((resolve, reject) => {
      let settled = false;
      let res = null;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      };
      const req = https.request({
        protocol: "https:",
        hostname: u.hostname.replace(/^\[|\]$/g, ""),
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
        agent,
        servername: o.servername,
      });
      const connectTimer = setTimeout(() => req.destroy(fetchFailed(coded("Connect Timeout Error", "UND_ERR_CONNECT_TIMEOUT"))), connectMs);
      req.on("socket", (s) => {
        // A kept connection is open already; a new one counts as open once its TLS handshake is done.
        if (req.reusedSocket) clearTimeout(connectTimer);
        else s.once("secureConnect", () => clearTimeout(connectTimer));
      });
      req.setTimeout(idleMs, () => req.destroy(fetchFailed(coded("Nothing sent or received for too long", "UND_ERR_SOCKET"))));
      const onAbort = () => {
        const why = signal.reason;
        req.destroy(why);
        res?.destroy(why);
        fail(why);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      req.on("error", (e) => {
        if (settled) return;
        // The far end closed a kept connection as this call went out on it: the call never reached it.
        if (again && req.reusedSocket && !res && (e?.code === "ECONNRESET" || e?.code === "EPIPE")) {
          settled = true;
          clearTimeout(connectTimer);
          signal?.removeEventListener("abort", onAbort);
          resolve(send(u, method, headers, body, signal, false));
          return;
        }
        fail(e instanceof TypeError && e.message === "fetch failed" ? e : e === signal?.reason ? e : fetchFailed(e));
      });
      req.on("response", (r) => {
        res = r;
        clearTimeout(connectTimer);
        const status = r.statusCode ?? 0;
        const h = new Headers();
        for (let i = 0; i + 1 < r.rawHeaders.length; i += 2) {
          try {
            h.append(r.rawHeaders[i], r.rawHeaders[i + 1]);
          } catch {}
        }
        let stream = r;
        const enc = (h.get("content-encoding") ?? "").trim().toLowerCase();
        const decode = enc === "gzip" || enc === "x-gzip" ? zlib.createGunzip() : enc === "deflate" ? zlib.createInflate() : enc === "br" ? zlib.createBrotliDecompress() : null;
        if (decode) {
          r.on("error", (e) => decode.destroy(e));
          stream = r.pipe(decode);
          h.delete("content-encoding");
          h.delete("content-length");
        }
        const empty = method === "HEAD" || NO_BODY.has(status);
        if (empty) r.resume();
        let answer;
        try {
          answer = new Response(empty ? null : Readable.toWeb(stream), { status, statusText: r.statusMessage ?? "", headers: h });
        } catch (e) {
          r.destroy();
          return fail(fetchFailed(e));
        }
        settled = true;
        // A stop while the body is read ends the body.
        r.once("close", () => signal?.removeEventListener("abort", onAbort));
        resolve(answer);
      });
      req.end(body ?? undefined);
    });

  const f = async (url, init = {}) => {
    const signal = init.signal ?? null;
    if (signal?.aborted) throw signal.reason;
    const u = new URL(String(url));
    if (u.protocol !== "https:") throw fetchFailed(coded(`Only https:// here, not ${u.protocol}`, "ERR_INVALID_PROTOCOL"));
    // The body and headers as fetch would send them (a string, a Blob, bytes…), read whole: a part of a result is 16 MB
    // at most.
    const method = String(init.method ?? "GET").toUpperCase();
    const req0 = new Request(u, { method, headers: init.headers, body: init.body ?? null, ...(init.body instanceof ReadableStream && { duplex: "half" }) });
    const body = req0.body ? Buffer.from(await req0.arrayBuffer()) : null;
    if (signal?.aborted) throw signal.reason;
    const headers = Object.fromEntries(req0.headers);
    headers.host = o.servername;
    if (!headers["accept-encoding"]) headers["accept-encoding"] = "identity";
    delete headers["transfer-encoding"];
    delete headers.connection;
    if (body || SENDS_LENGTH.has(method)) headers["content-length"] = String(body?.length ?? 0);
    else delete headers["content-length"];
    return send(u, method, headers, body, signal, SAME_TWICE.has(method));
  };
  f.close = () => agent.destroy();
  return f;
}

/** Is this failure the address not answering (as the log's "Can't reach the studio" counts it)? */
export const unreachable = (e) => e?.name === "TimeoutError" || (e instanceof TypeError && e.message === "fetch failed");

const isJson = (res) => /json/i.test(res.headers.get("content-type") ?? "");
/** The second address's own refusal (its port serves the worker's calls only), never the studio's (always JSON). */
const refusedThere = (res) => [400, 403, 404, 405, 413, 421].includes(res.status) && !isJson(res);
/** The TLS alert the far end sent when it didn't take this PC's certificate (none, unknown, ended, revoked), if so. */
const certRefused = (e) => {
  const code = String(e?.cause?.code ?? e?.code ?? "");
  return /ALERT_(CERTIFICATE_REQUIRED|BAD_CERTIFICATE|UNKNOWN_CA|CERTIFICATE_REVOKED|CERTIFICATE_EXPIRED|CERTIFICATE_UNKNOWN|ACCESS_DENIED|HANDSHAKE_FAILURE)/.test(code) ? code : null;
};

/**
 * The studio's calls, by its main or its second address. `fetch` is the call to give the retry policy: a URL under the
 * main address goes to the address in use (the same path and query), anything else to `o.fetch` as it is.
 *
 * @param o { site, direct: { url, servername } (directOf), fetch (the main address's), directFetch (the second
 *   address's: by default tlsFetch), now, sleep, log, signal (the worker's stop), timing (tests: DIRECT's numbers) }
 */
export class StudioRoute {
  constructor(o) {
    this.o = o;
    this.t = { ...DIRECT, ...o.timing };
    this.site = String(o.site).replace(/\/+$/, "");
    this.direct = o.direct;
    this.mainFetch = o.fetch;
    this.directFetch = o.directFetch ?? tlsFetch({ servername: o.direct.servername, ...o.direct.tls, connectMs: this.t.connectMs, idleMs: this.t.idleMs });
    /** "main" or "direct": the address calls go to now. */
    this.via = "main";
    this.missAt = [];
    this.triedMainAt = -Infinity;
    this.trying = null;
    this.refusalSaid = false;
    this.fetch = (url, init) => this.call(url, init);
  }

  now() {
    return (this.o.now ?? Date.now)();
  }

  async call(url, init = {}) {
    const text = String(url);
    const rest = text === this.site ? "" : text.startsWith(`${this.site}/`) || text.startsWith(`${this.site}?`) ? text.slice(this.site.length) : null;
    if (rest === null) return this.mainFetch(url, init);
    if (this.via === "direct" && this.now() - this.triedMainAt >= this.t.backAfterMs) this.tryMain(0);
    const via = this.via;
    try {
      if (via === "main") return await this.mainFetch(url, init);
      const res = await this.directFetch(`${this.direct.url}${rest}`, init);
      if (refusedThere(res)) {
        if (!this.refusalSaid) this.o.log?.(`The studio's direct address refused a call (HTTP ${res.status}): its port takes the worker's calls only, with a worker's token.`);
        this.refusalSaid = true;
        this.miss(via);
      }
      return res;
    } catch (e) {
      if (via === "direct" && !this.refusalSaid && certRefused(e)) {
        this.o.log?.(`The studio's direct address refused this PC's certificate (${certRefused(e)}): studioDirect needs a cert and key it takes.`);
        this.refusalSaid = true;
      }
      if (unreachable(e) && !this.o.signal?.aborted) this.miss(via);
      throw e;
    }
  }

  /** One call to `via` that didn't get through. Calls that went out before a change of address don't count. */
  miss(via) {
    if (via !== this.via) return;
    const t = this.now();
    this.missAt = this.missAt.filter((x) => t - x < this.t.windowMs);
    this.missAt.push(t);
    if (this.missAt.length < this.t.misses) return;
    this.missAt = [];
    if (via === "main") this.use("direct");
    // The second address fails too: the main one gets a try soon (it goes back only if that answers well).
    else this.tryMain(this.t.retryMainMs);
  }

  use(via) {
    this.via = via;
    this.missAt = [];
    this.refusalSaid = false;
    if (via === "direct") {
      this.triedMainAt = this.now();
      this.o.log?.("Reaching the studio by its direct address.");
    } else this.o.log?.("Reaching the studio by its main address again.");
  }

  /** A try of the main address, beside the calls (they go on by the second address). `gap`: the soonest after the last. */
  tryMain(gap) {
    const t = this.now();
    if (this.trying || t - this.triedMainAt < gap) return;
    this.triedMainAt = t;
    this.trying = this.answersWell()
      .catch(() => false)
      .then((well) => {
        this.triedMainAt = this.now();
        if (well && this.via === "direct") this.use("main");
      })
      .finally(() => {
        this.trying = null;
      });
  }

  /** The main address answers a read, quickly, several times in a row. */
  async answersWell() {
    for (let i = 0; i < this.t.probes; i++) {
      if (this.o.signal?.aborted) return false;
      if (i) await (this.o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(this.t.probeGapMs);
      const res = await this.mainFetch(`${this.site}${PROBE_PATH}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(this.t.probeMs) }).catch(() => null);
      res?.body?.cancel().catch(() => {});
      if (!res?.ok) return false;
    }
    return true;
  }

  close() {
    this.directFetch.close?.();
  }
}
