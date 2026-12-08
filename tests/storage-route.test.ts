import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { startS3StandIn, type StandIn } from "./helpers/s3-stand-in";
import { tempDir } from "./helpers/temp-dir";

/**
 * GET and POST /api/storage (Settings → Storage and `fuobe storage`): where the stored files are kept and a move between
 * the disk and S3-compatible storage (a stand-in on this computer). The owner only, and the connection's secret is in
 * no answer.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const dir = tempDir("fuobe-storage-route-");
process.env.FUOBE_DATA_DIR = dir;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_TRUST_PROXY;
const auth = await import("@/server/auth");
const admin = await import("@/server/admin-tokens");
const { resetRates } = await import("@/server/rate");
const { ownerOnly } = await import("@/lib/guest-access");
const { proxy } = await import("@/proxy");
const storage = await import("@/server/storage");
const s3place = await import("@/server/file-store-s3");
const move = await import("@/server/storage-move");
const route = await import("@/app/api/storage/route");

const URL_ = "/api/storage";
const req = (o: { method?: string; token?: string; cookie?: string; body?: unknown } = {}) =>
  new NextRequest(`http://localhost:3000${URL_}`, {
    method: o.method ?? "GET",
    headers: {
      ...(o.token && { authorization: `Bearer ${o.token}` }),
      ...(o.cookie && { cookie: `${auth.SESSION_COOKIE}=${o.cookie}` }),
      ...(o.body !== undefined && { "content-type": "application/json" }),
    },
    ...(o.body !== undefined && { body: JSON.stringify(o.body) }),
  });
const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";
const post = (body: unknown, who: { cookie?: string; token?: string } = { cookie: owner }) => route.POST(req({ method: "POST", body, ...who }));

let s3: StandIn;
let owner = "";
let account = "";
let apiToken = "";
beforeAll(async () => {
  s3 = await startS3StandIn();
  s3.connect();
  auth.setPassword("install password");
  owner = auth.createSession().value;
  account = auth.createSession(auth.createAccount("storage@example.com", "long enough").id).value;
  apiToken = auth.createToken("command line").token;
});
afterAll(async () => {
  move.stopStorageRunner();
  await globalThis.__fuobeStorageMove?.running;
  await s3place.opsSettled();
  await s3.close();
  delete process.env.FUOBE_PUBLIC_SIGNUP;
});
beforeEach(() => resetRates());

describe("where the stored files are kept: the owner only", () => {
  it("is the owner's at the proxy, for reads too", () => {
    expect(ownerOnly("GET", URL_)).toBe(true);
    expect(ownerOnly("POST", URL_)).toBe(true);
    for (const method of ["GET", "POST"]) {
      expect(proxy(req({ method })).status, method).toBe(401);
      expect(proxy(req({ method, cookie: account })).status, method).toBe(403);
      expect(passed(proxy(req({ method, cookie: owner }))), method).toBe(true);
      expect(passed(proxy(req({ method, token: apiToken }))), method).toBe(true);
    }
  });

  it("refuses a guest, an account and an admin token itself, and changes nothing for them", async () => {
    const adminToken = admin.createAdminToken({ name: "every scope", scopes: [...admin.SCOPES], expiresInDays: null }).token;
    for (const who of [{}, { cookie: account }, { token: adminToken }, { token: adminToken, cookie: owner }]) {
      const read = await route.GET(req(who));
      expect(read.status).toBe(403);
      expect(await read.json()).toEqual({ error: "Only the studio's owner sees where files are kept." });
      expect((await post({ action: "move", to: "s3" }, who)).status).toBe(403);
    }
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });
    admin.revokeAllAdminTokens();
  });

  it("tells the owner where the files are and what is connected, never the secret", async () => {
    for (const who of [{ cookie: owner }, { token: apiToken }]) {
      const res = await route.GET(req(who));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(text).not.toContain(s3.secret);
      expect(JSON.parse(text)).toEqual({
        active: "disk",
        s3: { ready: true, endpoint: s3.endpoint, bucket: s3.bucket, keyId: s3.keyId, secretSet: true, problem: null },
        waiting: 0,
        move: null,
      });
    }
  });
});

describe("where the stored files are kept: the move, from the page or the command line", () => {
  it("moves the files, holds and goes on, and removes the old copies when asked", async () => {
    const data = Array.from({ length: 3 }, () => crypto.randomBytes(2000));
    const files = data.map((d) => storage.saveFile({ data: d, contentType: "image/png", source: "upload" }));

    for (const body of [null, {}, { action: "move" }, { action: "move", to: "tape" }, { action: "start" }]) {
      const bad = await post(body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
    for (const action of ["pause", "resume", "remove-old"]) {
      const early = await post({ action });
      expect(early.status, action).toBe(409);
      expect(await early.json()).toMatchObject({ error: "No move is under way.", status: { active: "disk", move: null } });
    }
    const here = await post({ action: "move", to: "disk" });
    expect(here.status).toBe(409);
    expect((await here.json()).error).toBe("Your files are on this disk already.");

    // Held before its first file, so the page's Pause and Resume have something to hold.
    let carried = 0;
    globalThis.__fuobeStorageMoveStep = async () => {
      if (++carried === 1) move.pauseMove();
    };
    const started = await post({ action: "move", to: "s3" }, { token: apiToken });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ active: "disk", move: { from: "disk", to: "s3", phase: "copying" } });
    await move.moveSettled();
    expect(await (await route.GET(req({ cookie: owner }))).json()).toMatchObject({ active: "disk", move: { phase: "copying", paused: true } });
    globalThis.__fuobeStorageMoveStep = undefined;
    expect(await (await post({ action: "resume" })).json()).toMatchObject({ move: { paused: false } });
    await move.moveSettled();
    const moved = (await (await route.GET(req({ cookie: owner }))).json()) as ReturnType<typeof move.storageStatus>;
    expect(moved).toMatchObject({ active: "s3", move: { phase: "switched", files: 3, filesDone: 3, filesToCheck: 0 } });
    for (const [i, a] of files.entries()) expect((await storage.readRef(a.id)).data.equals(data[i])).toBe(true);

    const there = await post({ action: "move", to: "s3" });
    expect(there.status).toBe(409);
    expect((await there.json()).error).toBe("Your files are in S3-compatible storage already.");

    const removing = await post({ action: "remove-old" });
    expect(removing.status).toBe(200);
    await move.moveSettled();
    expect(await (await route.GET(req({ cookie: owner }))).json()).toMatchObject({ active: "s3", move: null });
    for (const [i, a] of files.entries()) expect((await storage.readRef(a.id)).data.equals(data[i])).toBe(true);
  });

  it("says what is missing when the storage isn't connected, with no secret in the sentence", async () => {
    const secret = process.env.FUOBE_S3_SECRET!;
    try {
      // Back on the disk first, so there is a move to S3-compatible storage to ask for.
      await post({ action: "move", to: "disk" });
      await move.moveSettled();
      await post({ action: "remove-old" });
      await move.moveSettled();
      process.env.FUOBE_S3_SECRET = "not-the-secret";
      const refused = await post({ action: "move", to: "s3" });
      expect(refused.status).toBe(409);
      const text = await refused.text();
      expect(text).not.toContain("not-the-secret");
      expect(JSON.parse(text)).toMatchObject({ status: { active: "disk", move: null, s3: { secretSet: true } } });
      delete process.env.FUOBE_S3_SECRET;
      const unset = await post({ action: "move", to: "s3" });
      expect(unset.status).toBe(409);
      expect(await unset.json()).toMatchObject({ error: s3place.NOT_CONNECTED, status: { s3: { ready: false, secretSet: false } } });
    } finally {
      process.env.FUOBE_S3_SECRET = secret;
    }
  });

  it("takes 30 changes a minute", async () => {
    for (let i = 0; i < 30; i++) expect((await post({ action: "pause" })).status).toBe(409);
    const slow = await post({ action: "pause" });
    expect(slow.status).toBe(429);
    expect(Number(slow.headers.get("retry-after"))).toBeGreaterThan(0);
    // Reading isn't counted.
    expect((await route.GET(req({ cookie: owner }))).status).toBe(200);
  });
});

describe("fuobe storage: the same from the command line", () => {
  /** The command line in this process, its requests answered by the proxy and then the route, as a server would. */
  async function fuobe(args: string[], token: string | null = apiToken) {
    const { main } = await import("../bin/lib/cli.mjs");
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      stdout: { write: (t: string) => out.push(t) },
      stderr: { write: (t: string) => err.push(t) },
      env: { FUOBE_URL: "http://localhost:3000", ...(token && { FUOBE_TOKEN: token }), FUOBE_CONFIG: `${dir}/cli-config.json` },
      cwd: dir,
      home: dir,
      fetch: async (url: URL | string, init: RequestInit = {}) => {
        const make = () => new NextRequest(String(url), init as ConstructorParameters<typeof NextRequest>[1]);
        const gate = proxy(make());
        if (!passed(gate)) return gate;
        return make().method === "GET" ? route.GET(make()) : route.POST(make());
      },
      columns: 100,
      stdinIsTTY: false,
      stderrIsTTY: false,
      now: () => Date.now(),
      sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
      onInterrupt: () => () => {},
      ask: async () => "n",
      readStdin: async () => "",
    };
    const code = await main(args, io);
    return { code, out: out.join(""), err: err.join("") };
  }

  it("says where the files are, moves them and follows the move, and removes the old copies", async () => {
    const data = crypto.randomBytes(5000);
    const file = storage.saveFile({ data, contentType: "image/png", source: "upload" });
    expect(move.storageStatus()).toMatchObject({ active: "disk", move: null });

    const where = await fuobe(["storage"]);
    expect(where.code).toBe(0);
    expect(where.out).toContain("Files are kept on the server's disk.");
    expect(where.out).toContain(`S3-compatible storage: ${s3.endpoint} · bucket ${s3.bucket} · key id ${s3.keyId} · secret set`);
    expect(where.out + where.err).not.toContain(s3.secret);

    expect((await fuobe(["storage", "move"])).code).toBe(2);
    expect((await fuobe(["storage", "move", "--to", "tape"])).code).toBe(2);
    expect((await fuobe(["storage", "shuffle"])).code).toBe(2);
    expect(move.storageStatus().move).toBeNull();

    const moved = await fuobe(["storage", "move", "--to", "s3", "--wait"]);
    expect(moved.code).toBe(0);
    expect(moved.out).toContain("Files are kept in S3-compatible storage.");
    expect(moved.out).toContain("Moved to S3-compatible storage. The old copies are still on the server's disk");
    expect((await storage.readRef(file.id)).data.equals(data)).toBe(true);

    const again = await fuobe(["storage", "move", "--to", "s3"]);
    expect(again.code).toBe(1);
    expect(again.err.trim()).toBe("Your files are in S3-compatible storage already.");

    const removed = await fuobe(["storage", "remove-old", "--wait", "--json"]);
    expect(removed.code).toBe(0);
    expect(removed.out).not.toContain(s3.secret);
    expect(JSON.parse(removed.out)).toMatchObject({ active: "s3", move: null, s3: { secretSet: true } });
    expect((await storage.readRef(file.id)).data.equals(data)).toBe(true);

    // And back, started without waiting: it goes on in the server.
    const back = await fuobe(["storage", "move", "--to", "disk"]);
    expect(back.code).toBe(0);
    await move.moveSettled();
    expect((await fuobe(["storage", "--wait"])).out).toContain("Files are kept on the server's disk.");
    expect((await fuobe(["storage", "pause"])).code).toBe(0);
    expect((await fuobe(["storage"])).out).toContain("Moved to the server's disk.");
  });

  it("needs the owner's API token", async () => {
    const guest = await fuobe(["storage"], null);
    expect(guest.code).toBe(1);
    expect(guest.err).toMatch(/needs an API token/);
    const adminToken = admin.createAdminToken({ name: "storage reader", scopes: [...admin.SCOPES], expiresInDays: null }).token;
    const other = await fuobe(["storage", "move", "--to", "s3"], adminToken);
    expect(other.code).toBe(1);
    expect(move.storageStatus().active).toBe("disk");
    admin.revokeAllAdminTokens();
  });
});
