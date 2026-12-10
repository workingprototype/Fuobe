import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startLinkedHost, type LinkedHost } from "./helpers/linked-host";
import { tempDir } from "./helpers/temp-dir";

/**
 * The routes of a person's sign-in to a linked Fuobe: /api/link (where it stands, start, the code, sign out, where
 * runs go) and /api/link/callback (the answer of the other Fuobe's Allow page). Who gets what: the owner one link,
 * each account its own, a guest none. No answer carries a token.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
// The Fuobe these tests link to is this same process (tests/helpers/linked-host.ts), so the rule that an install others
// run on links to none is set aside here. Its own tests: tests/remote-off.test.ts.
vi.mock("@/server/serves-others", () => ({ servesOthers: () => false }));
vi.setConfig({ testTimeout: 60_000 });

process.env.FUOBE_DATA_DIR = tempDir("fuobe-remote-routes-");
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
process.env.COMFYUI_URL = "http://127.0.0.1:9";
for (const k of ["FUOBE_PASSWORD", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS", "PORT"]) delete process.env[k];

const auth = await import("@/server/auth");
const apps = await import("@/server/account-apps");
const { resetRates } = await import("@/server/rate");
const link = await import("@/server/remote-link");
const route = await import("@/app/api/link/route");
const callback = await import("@/app/api/link/callback/route");
const guest = await import("@/lib/guest-access");

const SITE = "http://localhost:3000";
let host: LinkedHost;
let HOST = "";
/** The account on the other Fuobe that the people here sign in as. */
let there = "";
/** An account of this install. */
let here = "";
let ownerCookie = "";
let accountCookie = "";
const said: string[] = [];

beforeAll(async () => {
  host = await startLinkedHost();
  HOST = host.url;
  process.env.FUOBE_REMOTE_URL = HOST;
  auth.setPassword("install password");
  there = auth.createAccount("there@example.com", "long enough").id;
  here = auth.createAccount("here@example.com", "long enough").id;
  ownerCookie = `${auth.SESSION_COOKIE}=${auth.createSession().value}`;
  accountCookie = `${auth.SESSION_COOKIE}=${auth.createSession(here).value}`;
});
afterAll(async () => {
  process.env.FUOBE_REMOTE_URL = "";
  await host.close();
});
beforeEach(() => {
  resetRates();
  host.reset();
  link.forgetLink(link.OWNER);
  link.forgetLink(`account:${here}`);
  for (const g of apps.listGrants(there)) apps.revokeGrant(there, g.id);
});

/** What the routes answer, as far as these tests read it. */
type Answer = {
  remote: Record<string, unknown> & { state: string; placeName: string; name: string; accountUrl: string; code: { code: string } };
  code: { code: string };
  state: string;
  url: string;
  error: string;
  balance: unknown;
};

const get = async (path: string, cookie?: string) => {
  const res = await route.GET(new Request(`${SITE}${path}`, { headers: { host: "localhost:3000", ...(cookie && { cookie }) } }));
  const text = await res.text();
  said.push(text);
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Answer, headers: res.headers };
};
const post = async (body: unknown, cookie?: string) => {
  const text = JSON.stringify(body);
  const res = await route.POST(
    new Request(`${SITE}/api/link`, { method: "POST", headers: { host: "localhost:3000", origin: SITE, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...(cookie && { cookie }) }, body: text }),
  );
  const out = await res.text();
  said.push(out);
  return { status: res.status, body: (out ? JSON.parse(out) : null) as Answer, headers: res.headers };
};
const back = (query: string, cookie?: string) => callback.GET(new Request(`${SITE}/api/link/callback?${query}`, { headers: { host: "localhost:3000", ...(cookie && { cookie }) } }));
/** The other Fuobe's account types the code and allows. */
const allowCode = (code: string) => apps.decideDevice(apps.deviceForUserCode(code)!.id, there, true);
/** The wait between two asks of a code has passed. */
const waited = () => link.remoteDb().prepare("UPDATE remote_link_codes SET next_at = 0").run();
/** The other Fuobe's Allow page allows a sign-in this install started. */
const allowUrl = (url: string) => {
  const q = new URL(url).searchParams;
  const code = apps.issueCode(there, {
    redirectUri: q.get("redirect_uri")!,
    address: new URL(q.get("redirect_uri")!).origin,
    challenge: q.get("code_challenge")!,
    state: q.get("state")!,
    appName: q.get("app_name")!,
    appVersion: q.get("app_version"),
    installId: q.get("install_id"),
  });
  return `state=${encodeURIComponent(q.get("state")!)}&code=${encodeURIComponent(code!)}`;
};

describe("who gets what", () => {
  it("a guest has no link: the routes aren't there, and the callback sends them home", async () => {
    expect((await get("/api/link")).status).toBe(404);
    expect((await post({ action: "start", way: "code" })).status).toBe(404);
    const res = await back("state=x&code=y");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${SITE}/`);
    expect(host.calls).toHaveLength(0);
    // The sign-in proxy lets an account reach its own link, and nobody without one.
    expect(guest.accountOwnRead("/api/link")).toBe(true);
    expect(guest.accountOwnRead("/api/link/callback")).toBe(true);
    expect(guest.accountMayChange("POST", "/api/link", "")).toBe(true);
    expect(guest.accountMayChange("DELETE", "/api/link", "")).toBe(false);
    expect(guest.guestRead("/api/link")).toEqual({ kind: "closed" });
    expect(guest.guestRead("/api/link/callback")).toEqual({ kind: "closed" });
  });

  it("the owner reads where the link stands: the place by name, nobody signed in, both ways offered", async () => {
    const a = await get("/api/link", ownerCookie);
    expect(a.status).toBe(200);
    expect(a.headers.get("cache-control")).toBe("no-store");
    expect(a.body.remote).toMatchObject({ state: "none", origin: HOST, hostName: new URL(HOST).host, runs: false, own: false, browser: true });
    expect(a.body.remote.placeName).toBeTruthy();
    expect(a.body).not.toHaveProperty("balance");
  });

  it("the owner and an account each have their own link", async () => {
    const mine = await post({ action: "start", way: "code" }, accountCookie);
    expect(mine.status).toBe(200);
    allowCode(mine.body.code.code);
    waited();
    expect((await post({ action: "poll" }, accountCookie)).body.state).toBe("linked");
    expect((await get("/api/link", accountCookie)).body.remote.state).toBe("linked");
    expect((await get("/api/link", ownerCookie)).body.remote.state).toBe("none");
    // Signing out as the account leaves the owner's (none) as it is, and ends the account's.
    await post({ action: "sign-out" }, accountCookie);
    expect((await get("/api/link", accountCookie)).body.remote.state).toBe("none");
    expect(apps.listGrants(there)).toHaveLength(0);
  });

  it("where runs go is kept once signed in: before that nothing is kept for the linked Fuobe", async () => {
    for (const body of [{ action: "pick", pick: "linked" }, { action: "pick", pick: "own" }, { action: "auto", auto: "on" }]) {
      const res = await post(body, ownerCookie);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body).toMatchObject({ code: "link-sign-in" });
    }
    expect((await get("/api/link", ownerCookie)).body.remote).not.toHaveProperty("pick");
    expect((await get("/api/link", ownerCookie)).body.remote).not.toHaveProperty("auto");
    expect(host.calls.filter((c) => c.path !== "/api/v1/site")).toHaveLength(0);
  });
});

describe("sign in", () => {
  it("with a code: shown, asked about, and signed in once it is allowed there", async () => {
    const started = await post({ action: "start", way: "code" }, ownerCookie);
    expect(started.status).toBe(200);
    expect(started.body.code).toMatchObject({ page: `${HOST}/link/code` });
    expect(started.body.code.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    // The same code while it waits (a second tab, a reload), in the status too.
    expect((await post({ action: "start", way: "code" }, ownerCookie)).body.code.code).toBe(started.body.code.code);
    expect((await get("/api/link", ownerCookie)).body.remote.code.code).toBe(started.body.code.code);
    expect((await post({ action: "poll" }, ownerCookie)).body.state).toBe("waiting");
    allowCode(started.body.code.code);
    waited();
    const done = await post({ action: "poll" }, ownerCookie);
    expect(done.body.state).toBe("linked");
    expect(done.body.remote).toMatchObject({ state: "linked", runs: true });
    expect(done.body.remote.name).toBeTruthy();
    expect(done.body.remote.accountUrl.startsWith(`${HOST}/`)).toBe(true);
    expect(done.body.remote).not.toHaveProperty("code");
  });

  it("a code can be dropped", async () => {
    await post({ action: "start", way: "code" }, ownerCookie);
    expect((await post({ action: "cancel-code" }, ownerCookie)).body.remote).not.toHaveProperty("code");
    expect((await post({ action: "poll" }, ownerCookie)).body.state).toBe("ended");
  });

  it("with the browser: the other Fuobe's Allow page, then back to the page it started from", async () => {
    const started = await post({ action: "start", way: "browser", back: "/image?draft=1" }, ownerCookie);
    expect(started.status).toBe(200);
    expect(started.body.url.startsWith(`${HOST}/link/allow?`)).toBe(true);
    expect(new URL(started.body.url).searchParams.get("redirect_uri")).toBe(`${SITE}/api/link/callback`);
    const res = await back(allowUrl(started.body.url), ownerCookie);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${SITE}/image?draft=1&link=ok`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await get("/api/link", ownerCookie)).body.remote.state).toBe("linked");
  });

  it("an answer that isn't this person's, or comes twice, starts nothing and stays on this site", async () => {
    const started = await post({ action: "start", way: "browser", back: "/image" }, ownerCookie);
    const answer = allowUrl(started.body.url);
    // Another person's browser brings the owner's answer.
    const other = await back(answer, accountCookie);
    expect(other.headers.get("location")).toBe(`${SITE}/?link=again`);
    expect((await get("/api/link", accountCookie)).body.remote.state).toBe("none");
    // Used up: the owner's own try with it starts nothing either.
    expect((await back(answer, ownerCookie)).headers.get("location")).toBe(`${SITE}/?link=again`);
    expect((await get("/api/link", ownerCookie)).body.remote.state).toBe("none");
    // A made-up state.
    expect((await back("state=made-up&code=x", ownerCookie)).headers.get("location")).toBe(`${SITE}/?link=again`);
  });

  it("Not now there comes back saying so", async () => {
    const started = await post({ action: "start", way: "browser", back: "/settings" }, ownerCookie);
    const state = new URL(started.body.url).searchParams.get("state")!;
    const res = await back(`state=${encodeURIComponent(state)}&error=access_denied`, ownerCookie);
    expect(res.headers.get("location")).toBe(`${SITE}/settings?link=no`);
  });

  it("a page to come back to on another site is never used", async () => {
    const started = await post({ action: "start", way: "browser", back: "//elsewhere.example/x" }, ownerCookie);
    const res = await back(allowUrl(started.body.url), ownerCookie);
    expect(res.headers.get("location")).toBe(`${SITE}/?link=ok`);
  });

  it("the other Fuobe not answering says so, and to try again", async () => {
    host.down = true;
    const res = await post({ action: "start", way: "code" }, ownerCookie);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(res.body.error).toMatch(/^Reconnecting to .+\. Try again in a moment\.$/);
  });
});

describe("signed in", () => {
  const signIn = async (cookie = ownerCookie) => {
    const started = await post({ action: "start", way: "code" }, cookie);
    allowCode(started.body.code.code);
    waited();
    expect((await post({ action: "poll" }, cookie)).body.state).toBe("linked");
  };

  it("where runs go: the linked Fuobe until the person picks, and their pick is kept", async () => {
    await signIn();
    expect((await get("/api/link", ownerCookie)).body.remote).toMatchObject({ runs: true });
    expect((await get("/api/link", ownerCookie)).body.remote).not.toHaveProperty("pick");
    expect((await post({ action: "pick", pick: "own" }, ownerCookie)).body.remote).toMatchObject({ pick: "own" });
    expect((await post({ action: "pick", pick: "linked" }, ownerCookie)).body.remote).toMatchObject({ pick: "linked", runs: true });
    expect((await post({ action: "pick", pick: null }, ownerCookie)).body.remote).not.toHaveProperty("pick");
    expect((await post({ action: "auto", auto: "on" }, ownerCookie)).body.remote).toMatchObject({ auto: "on" });
    expect((await post({ action: "auto", auto: "off" }, ownerCookie)).body.remote).toMatchObject({ auto: "off" });
    // A pick outlives a sign-out: it is the person's, not the link's.
    await post({ action: "pick", pick: "own" }, ownerCookie);
    await post({ action: "sign-out" }, ownerCookie);
    await signIn();
    expect((await get("/api/link", ownerCookie)).body.remote).toMatchObject({ pick: "own" });
    await post({ action: "pick", pick: null }, ownerCookie);
  });

  it("the account menu's lines are asked of the other Fuobe when the menu opens", async () => {
    await signIn();
    host.reset();
    host.answer = (c) => (c.path.startsWith("/api/v1/balance") ? { status: 200, body: { chip: "as it words it", text: "its own line", lines: [{ label: "Today", text: "so far" }], link: { label: "See more", url: `${HOST}/account` } } } : undefined);
    const a = await get("/api/link?balance=1&fresh=1", ownerCookie);
    expect(a.body.balance).toEqual({ amount: 0, chip: "as it words it", text: "its own line", detail: [{ label: "Today", text: "so far" }], action: { label: "See more", url: `${HOST}/account` } });
    expect(host.callsOf("GET", /^\/api\/v1\/balance/)).toHaveLength(1);
    // Read without the menu: nothing is asked.
    host.reset();
    await get("/api/link", ownerCookie);
    expect(host.calls).toHaveLength(0);
  });

  it("a press of a button the other Fuobe gave goes there, and only when signed in", async () => {
    expect((await post({ action: "button", key: "linked:notify.me" }, ownerCookie)).status).toBe(409);
    await signIn();
    host.answer = (c) => (c.path === "/api/v1/button" ? { status: 200, body: { ok: true, text: "Thanks, noted." } } : undefined);
    expect((await post({ action: "button", key: "linked:notify.me" }, ownerCookie)).body).toEqual({ ok: true, text: "Thanks, noted." });
  });

  it("Sign out ends the link there and forgets it here", async () => {
    await signIn();
    expect(apps.listGrants(there)).toHaveLength(1);
    const out = await post({ action: "sign-out" }, ownerCookie);
    expect(out.body.remote).toMatchObject({ state: "none", runs: false });
    expect(out.body.remote).not.toHaveProperty("name");
    expect(apps.listGrants(there)).toHaveLength(0);
  });
});

describe("limits of the routes", () => {
  it("a body that isn't one of the actions, or is too long, is turned down", async () => {
    for (const bad of [{ action: "start" }, { action: "start", way: "phone" }, { action: "pick", pick: "cloud" }, { action: "poll", more: 1 }, { action: "token" }, null, "words", { action: "button", key: "" }]) {
      expect((await post(bad, ownerCookie)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await post({ action: "start", way: "browser", back: `/${"a".repeat(5000)}` }, ownerCookie)).status).toBe(413);
    expect(host.calls).toHaveLength(0);
  });

  it("sign-ins started too often are asked to wait, with how long", async () => {
    for (let i = 0; i < 12; i++) expect((await post({ action: "start", way: "browser" }, ownerCookie)).status).toBe(200);
    const res = await post({ action: "start", way: "browser" }, ownerCookie);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // One person's presses never slow another's.
    expect((await post({ action: "start", way: "browser" }, accountCookie)).status).toBe(200);
  });

  it("no answer of these routes ever carried a token", () => {
    expect(said.length).toBeGreaterThan(30);
    for (const text of said) expect(text).not.toMatch(/fuobe_ap[pr]_|access_token|refresh_token|device_code|code_verifier/);
  });
});
