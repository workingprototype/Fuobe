import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { tempDir } from "./helpers/temp-dir";
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

/**
 * The Library's sort, search, studio counts and the runs it opens or cancels by id, for an account (public sign-up):
 * its own runs only, in either order; a guest none; someone else's run is refused like one that doesn't exist.
 */

const dir = tempDir("fuobe-signup-library-");
process.env.FUOBE_DATA_DIR = dir;
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_ALLOWED_ORIGINS;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
const auth = await import("@/server/auth");
const { proxy } = await import("@/proxy");
const access = await import("@/lib/guest-access");
const { db } = await import("@/server/db");
const { GET: list } = await import("@/app/api/generations/route");
const { GET: facets } = await import("@/app/api/generations/facets/route");
afterAll(() => {
  delete process.env.FUOBE_PUBLIC_SIGNUP;
});

const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";
const cookieOf = (value: string) => ({ headers: { cookie: `${auth.SESSION_COOKIE}=${value}` } });
function req(url: string, init: { method?: string; cookie?: string } = {}) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = `${auth.SESSION_COOKIE}=${init.cookie}`;
  return new NextRequest(`http://localhost:3000${url}`, { method, headers, ...(method !== "GET" && method !== "HEAD" && { body: "{}" }) });
}

let account = "";
let accountId = "";
let other = "";
let owner = "";
const run = (id: string, who: string | null, at: number, feature = "image", prompt = "koi pond") =>
  db()
    .prepare(
      "INSERT INTO generations (id, feature, model_id, engine, provider, op, kind, status, prompt, request_json, outputs_json, created_at, updated_at) VALUES (?, ?, 'm', 'open', 'comfyui', 't2i', 'image', 'queued', ?, ?, '[]', ?, ?)",
    )
    .run(id, feature, prompt, JSON.stringify({ feature, modelId: "m", prompt, ...(who && { account: who }) }), at, at);

beforeAll(() => {
  auth.setPassword("install password");
  const a = auth.createAccount("lib-visitor@example.com", "long enough");
  accountId = a.id;
  account = auth.createSession(a.id).value;
  other = auth.createAccount("lib-other@example.com", "long enough").id;
  owner = auth.createSession().value;
  run("mine-1", accountId, 100);
  run("mine-2", accountId, 200, "video");
  run("mine-3", accountId, 300);
  run("owners-1", null, 150);
  run("others-1", other, 250, "video");
});

const ids = async (query: string, cookie?: string) =>
  ((await (await list(new Request(`http://localhost:3000/api/generations?${query}`, cookie ? cookieOf(cookie) : undefined))).json()) as { items: { id: string }[] }).items.map((g) => g.id);

describe("an account's Library, sorted and searched", () => {
  it("lists its own runs only, newest or oldest first, and pages them", async () => {
    expect(passed(proxy(req("/api/generations?order=oldest&q=koi%20pond", { cookie: account })))).toBe(true);
    expect(await ids("q=koi", account)).toEqual(["mine-3", "mine-2", "mine-1"]);
    expect(await ids("q=koi&order=oldest", account)).toEqual(["mine-1", "mine-2", "mine-3"]);
    expect(await ids("q=pond%20koi&order=oldest&limit=2", account)).toEqual(["mine-1", "mine-2"]);
    expect(await ids(`q=koi&order=oldest&limit=2&before=200:mine-2`, account)).toEqual(["mine-3"]);
    // The owner's own, never an account's.
    expect(await ids("q=koi&order=oldest", owner)).toEqual(["owners-1"]);
  });

  it("finds none of another's runs by their id", async () => {
    expect(await ids("q=others-1", account)).toEqual([]);
    expect(await ids("q=owners-1", account)).toEqual([]);
  });

  it("gives a guest nothing", async () => {
    expect(await (await proxy(req("/api/generations?order=oldest&q=koi"))).json()).toEqual({ items: [] });
    expect(await ids("order=oldest&q=koi")).toEqual([]);
  });

  it("counts its own runs per studio only", async () => {
    const mine = await (await facets(new Request("http://localhost:3000/api/generations/facets", cookieOf(account)))).json();
    expect(mine.features).toEqual([
      { id: "image", count: 2 },
      { id: "video", count: 1 },
    ]);
    const owners = await (await facets(new Request("http://localhost:3000/api/generations/facets", cookieOf(owner)))).json();
    expect(owners.features).toEqual([{ id: "image", count: 1 }]);
    expect(access.NO_FACETS.features).toEqual([]);
    expect(await proxy(req("/api/generations/facets")).json()).toEqual(access.NO_FACETS);
  });
});

describe("a run the Library opens or cancels by id", () => {
  it("passes its own, and refuses another's and a missing one alike", async () => {
    for (const method of ["GET", "POST"]) {
      const path = (id: string) => (method === "GET" ? `/api/generations/${id}` : `/api/generations/${id}/cancel`);
      expect(passed(proxy(req(path("mine-1"), { method, cookie: account }))), method).toBe(true);
      const theirs = proxy(req(path("others-1"), { method, cookie: account }));
      const owners = proxy(req(path("owners-1"), { method, cookie: account }));
      const missing = proxy(req(path("no-such-run"), { method, cookie: account }));
      expect(theirs.status).toBe(403);
      expect(owners.status).toBe(403);
      expect(missing.status).toBe(theirs.status);
      expect(await missing.json()).toEqual(await theirs.json());
    }
  });
});
