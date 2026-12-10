import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GenerationRequest } from "@/lib/catalog/types";
import { tempDir } from "./helpers/temp-dir";

/**
 * An install others run on (its GPUs run for its accounts, or apps link to it) links to no other Fuobe: for the owner,
 * for an account, at whatever address it was reached, and in the work no request asked for, and it asks none for the
 * newest version. Whatever FUOBE_REMOTE_URL says, and even where a link was made before the install began to run for
 * others.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.setConfig({ testTimeout: 60_000 });

process.env.FUOBE_DATA_DIR = tempDir("fuobe-remote-off-");
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.COMFYUI_URL = "http://127.0.0.1:9";
for (const k of ["FUOBE_PASSWORD", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_ACCOUNT_APPS", "FUOBE_BILLING_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS", "PORT"]) delete process.env[k];

const OTHER = "https://other.example";
process.env.FUOBE_REMOTE_URL = OTHER;

const auth = await import("@/server/auth");
const { db } = await import("@/server/db");
const { resetRates } = await import("@/server/rate");
const { getGeneration } = await import("@/server/generations");
const link = await import("@/server/remote-link");
const place = await import("@/server/remote-place");
const runs = await import("@/server/remote-runs");
const { remoteTurn } = await import("@/server/remote-turn");
const { servesOthers } = await import("@/server/serves-others");
const update = await import("@/server/update-check");
const { notLinkedNow } = await import("@/lib/remote-place");
const route = await import("@/app/api/link/route");
const callback = await import("@/app/api/link/callback/route");
const status = await import("@/app/api/status/route");

const SWITCHES = [
  ["FUOBE_HOSTED_RUNS", "1"],
  ["FUOBE_ACCOUNT_APPS", "1"],
] as const;
/** The names the install is reached at: its own, another name of the same server, its number, an inside name. */
const HOSTS = ["studio.example", "other-name.studio.example", "203.0.113.7", "inside-name:3000", "other.example"];

let ownerCookie = "";
let accountCookie = "";
let accountId = "";
/** Every call this server made to an address that isn't this computer's. */
const asked: string[] = [];

beforeAll(() => {
  auth.setPassword("install password");
  accountId = auth.createAccount("here@example.com", "long enough").id;
  ownerCookie = `${auth.SESSION_COOKIE}=${auth.createSession().value}`;
  accountCookie = `${auth.SESSION_COOKIE}=${auth.createSession(accountId).value}`;
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return real(input, init);
    asked.push(url);
    return Promise.resolve(Response.json({ error: "Not found" }, { status: 404 }));
  });
  // The install as one that linked before it began to run for others: both people signed in, said yes to moving
  // runs there, and a run of the owner's is going there.
  const d = link.remoteDb();
  const now = Date.now();
  for (const who of [link.OWNER, `account:${accountId}`]) {
    d.prepare("INSERT INTO remote_links (who, host, access, refresh, access_until, refresh_until, state, created_at, updated_at) VALUES (?, ?, 'kept', 'kept', ?, ?, 'linked', ?, ?)").run(who, OTHER, now + 3600_000, now + 86_400_000, now, now);
    place.setRemotePick(who, { pick: "linked", auto: "on" });
  }
});
afterAll(() => {
  vi.unstubAllGlobals();
  process.env.FUOBE_REMOTE_URL = "";
});
afterEach(() => {
  for (const [key] of SWITCHES) delete process.env[key];
  resetRates();
});

const ask = (host: string, path: string, cookie: string, init: RequestInit = {}) => new Request(`https://${host}${path}`, { ...init, headers: { host, cookie, ...(init.headers as Record<string, string> | undefined) } });
const start = (host: string, cookie: string) => {
  const body = JSON.stringify({ action: "start", way: "browser" });
  return route.POST(ask(host, "/api/link", cookie, { method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), origin: `https://${host}` }, body }));
};
const IMAGE = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse" } as GenerationRequest;

/** A run that failed on the person's own ComfyUI, as its row reads. */
function failedOwn(account?: string): string {
  const id = `own-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  db()
    .prepare(
      `INSERT INTO generations (id, batch_id, feature, preset_id, model_id, engine, provider, op, kind, status, progress, message, prompt, request_json, outputs_json, error, cost_usd, favorite, created_at, updated_at, completed_at)
       VALUES (?, NULL, 'image', NULL, 'oss-z-image-turbo', 'open', 'comfyui', 't2i', 'image', 'failed', NULL, NULL, 'a kite', ?, '[]', 'Your GPU ran out of memory.', NULL, 0, ?, ?, ?)`,
    )
    .run(id, JSON.stringify({ ...IMAGE, prompt: "a kite", ...(account && { account }) }), now, now, now);
  return id;
}

describe("an install others run on", () => {
  it("is linked to another Fuobe while it runs for nobody else (what the tests below turn off)", async () => {
    expect(servesOthers()).toBe(false);
    for (const cookie of [ownerCookie, accountCookie]) {
      const res = await route.GET(ask("studio.example", "/api/link", cookie));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { remote: { state: string; origin: string } }).remote).toMatchObject({ state: "linked", origin: OTHER });
    }
    const said = (await (await status.GET(ask("studio.example", "/api/status", ownerCookie))).json()) as { remote?: unknown };
    expect(said.remote).toMatchObject({ state: "linked", auto: "on" });
    // And it asks that Fuobe for the newest version.
    await new Promise((r) => setTimeout(r, 50));
    asked.length = 0;
    expect(update.updateState().asks).toBe(true);
    expect(await update.checkForUpdate({ changed: async () => false })).toBe("no-answer");
    expect(asked.filter((url) => url.startsWith(`${OTHER}/api/v1/site?v=`))).toHaveLength(1);
  });

  for (const [key, value] of SWITCHES) {
    it(`${key}=${value}: nobody links out, at whatever address the install was reached`, async () => {
      // (The name read the status asked for above has been answered by now.)
      await new Promise((r) => setTimeout(r, 50));
      asked.length = 0;
      process.env[key] = value;
      expect(servesOthers()).toBe(true);
      for (const host of HOSTS) {
        for (const [who, cookie] of [["the owner", ownerCookie], ["an account", accountCookie]] as const) {
          const what = `${who} at ${host}`;
          expect((await route.GET(ask(host, "/api/link", cookie))).status, what).toBe(404);
          expect((await route.GET(ask(host, "/api/link?balance=1", cookie))).status, what).toBe(404);
          expect((await start(host, cookie)).status, what).toBe(404);
          expect((await callback.GET(ask(host, "/api/link/callback?state=x&code=y", cookie))).status, what).toBe(404);
          const said = (await (await status.GET(ask(host, "/api/status", cookie))).json()) as Record<string, unknown>;
          expect(said, what).not.toHaveProperty("remote");
        }
        // A request that names the same host twice over a proxy is no different.
        const forwarded = new Request(`https://${host}/api/link`, { headers: { host: "127.0.0.1:3000", "x-forwarded-host": host, cookie: ownerCookie } });
        expect((await route.GET(forwarded)).status, host).toBe(404);
        // A run that names the other place, or would go there by the person's pick, is this install's own to answer.
        const viewer = auth.requestViewer(ask(host, "/api/generations", ownerCookie));
        expect(place.remoteFor(ask(host, "/api/generations", ownerCookie), viewer), host).toBeNull();
        for (const wish of ["pool", undefined] as const) {
          expect(await remoteTurn({ request: ask(host, "/api/generations", ownerCookie), viewer, req: IMAGE, body: IMAGE, wish, preview: false, own: () => true, planned: (fn) => fn() }), host).toBeNull();
        }
      }
      // The work no request asked for: a failed run isn't moved there, for the owner or an account.
      expect(await runs.moveFailedRun(failedOwn(), undefined)).toBe(false);
      expect(await runs.moveFailedRun(failedOwn(accountId), accountId)).toBe(false);
      // Nor is any Fuobe asked for the newest version.
      expect(await update.checkForUpdate({ changed: async () => false })).toBe("off");
      expect(update.updateState().asks).toBe(false);
      // Not one call went to any outside address.
      await new Promise((r) => setTimeout(r, 50));
      expect(asked).toEqual([]);
    });
  }

  it("at start, a run that was going on the other Fuobe ends here with where it went, and nothing is asked of it", async () => {
    const d = link.remoteDb();
    const id = `gone-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    db()
      .prepare(
        `INSERT INTO generations (id, batch_id, feature, preset_id, model_id, engine, provider, op, kind, status, progress, message, prompt, request_json, outputs_json, error, cost_usd, favorite, created_at, updated_at, completed_at)
         VALUES (?, NULL, 'image', NULL, 'oss-z-image-turbo', 'open', 'remote', 't2i', 'image', 'queued', NULL, NULL, 'a kite', ?, '[]', NULL, NULL, 0, ?, ?, NULL)`,
      )
      .run(id, JSON.stringify({ ...IMAGE, place: "remote" }), now, now);
    d.prepare("INSERT INTO remote_runs (id, who, host, request_id, run_id, state, body_json, tries, next_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'going', '{}', 0, 0, ?, ?)").run(id, link.OWNER, OTHER, `req-${id}`, "ab".repeat(10), now, now);
    asked.length = 0;
    process.env.FUOBE_HOSTED_RUNS = "1";
    await runs.resumeRemoteRuns();
    expect(getGeneration(id)).toMatchObject({ status: "failed", error: notLinkedNow("other.example") });
    expect(d.prepare("SELECT state FROM remote_runs WHERE id = ?").pluck().get(id)).toBe("ended");
    expect(globalThis.__fuobeRemoteRunner).toBeUndefined();
    expect(asked).toEqual([]);
  });
});
