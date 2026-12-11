import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listenOnFreePort } from "./helpers/fake-billing";
import { startLinkedHost, type LinkedHost } from "./helpers/linked-host";
import { tempDir } from "./helpers/temp-dir";

/**
 * Signing in to a linked Fuobe: with the browser, with a code, tokens that stay fresh, a link the other side ended,
 * and signing out. The other Fuobe is this process's own linked apps' API behind a small server
 * (tests/helpers/linked-host.ts), so every answer is a real one.
 */

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
// The Fuobe these tests link to is this same process (tests/helpers/linked-host.ts), so the rule that an install others
// run on links to none is set aside here. Its own tests: tests/remote-off.test.ts.
vi.mock("@/server/serves-others", () => ({ servesOthers: () => false }));
vi.setConfig({ testTimeout: 60_000 });

process.env.FUOBE_DATA_DIR = tempDir("fuobe-remote-link-");
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
for (const k of ["FUOBE_PASSWORD", "FUOBE_HOSTED_RUNS", "FUOBE_HOSTED_FREE", "FUOBE_BILLING_URL", "FUOBE_TRUST_PROXY", "FUOBE_ALLOWED_ORIGINS", "PORT"]) delete process.env[k];

const auth = await import("@/server/auth");
const apps = await import("@/server/account-apps");
const { resetRates } = await import("@/server/rate");
const link = await import("@/server/remote-link");
const { OWNER, RemoteError, remoteDb } = link;

const SITE = "http://localhost:3000";
let host: LinkedHost;
let HOST = "";
let accountId = "";

beforeAll(async () => {
  host = await startLinkedHost();
  HOST = host.url;
  process.env.FUOBE_REMOTE_URL = HOST;
  auth.setPassword("install password");
  accountId = auth.createAccount("ana@example.com", "long enough").id;
});
afterAll(async () => {
  process.env.FUOBE_REMOTE_URL = "";
  await host.close();
});
beforeEach(() => {
  resetRates();
  host.reset();
  link.forgetLink(OWNER);
  for (const g of apps.listGrants(accountId)) apps.revokeGrant(accountId, g.id);
});

type LinkRow = { access: string | null; refresh: string | null; access_until: number; refresh_until: number; state: string; name: string | null; account_url: string | null; grant_id: string | null };
const row = () => remoteDb().prepare("SELECT * FROM remote_links WHERE who = ?").get(OWNER) as LinkRow | undefined;
const refreshes = () => host.callsOf("POST", "/api/v1/link/token").filter((c) => (c.body as { grant_type?: string }).grant_type === "refresh_token");

/** Sign in with a code: the app asks for one, the account types it on the other Fuobe and allows. */
async function signInWithCode() {
  const code = await link.startCode(OWNER, HOST);
  if ("refused" in code) throw new Error("no code");
  const device = apps.deviceForUserCode(code.code);
  expect(device).toBeTruthy();
  expect(apps.decideDevice(device!.id, accountId, true)).toBe(true);
  // (Asked as if the wait between two asks had passed.)
  expect(await link.pollCode(OWNER, HOST, Date.now() + 60_000)).toBe("linked");
  return code;
}

describe("what the linked Fuobe says of itself", () => {
  it("is named by its address until it has answered, then by its own name, asked for at most every ten minutes", async () => {
    expect(link.remotePlaceName(HOST)).toBe(new URL(HOST).host);
    process.env.FUOBE_PLACE_NAME = "Ana's render box";
    process.env.FUOBE_HOSTED_RUNS = "1";
    process.env.FUOBE_HOSTED_FREE = "1";
    try {
      const site = await link.readRemoteSite(HOST, { fresh: true });
      expect(site.placeName).toBe("Ana's render box");
      expect(link.remotePlaceName(HOST)).toBe("Ana's render box");
      await link.readRemoteSite(HOST);
      await link.readRemoteSite(HOST);
      expect(host.callsOf("GET", "/api/v1/site")).toHaveLength(1);
      // Not answered: the name that was kept stays.
      host.down = true;
      expect((await link.readRemoteSite(HOST, { fresh: true })).placeName).toBe("Ana's render box");
    } finally {
      delete process.env.FUOBE_PLACE_NAME;
      delete process.env.FUOBE_HOSTED_RUNS;
      delete process.env.FUOBE_HOSTED_FREE;
    }
  });

  it("every call says which app it is, a call as the signed-in person says which install, and none goes anywhere but the linked address", async () => {
    await signInWithCode();
    await link.readAccount(OWNER, HOST);
    expect(host.calls.length).toBeGreaterThan(3);
    expect(host.calls.some((c) => c.bearer)).toBe(true);
    for (const c of host.calls) {
      expect(c.headers["x-fuobe-app-version"], c.path).toBe(link.appVersion());
      // (A sign-in names the install in what it sends; the header goes only with the person's own calls.)
      if (c.bearer) expect(c.headers["x-fuobe-install"], c.path).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      else expect(c.headers, c.path).not.toHaveProperty("x-fuobe-install");
    }
    await expect(link.hostFetch(HOST, "https://elsewhere.example/api/v1/site")).rejects.toMatchObject({ kind: "unreachable" });
    await expect(link.hostFetch(HOST, "//elsewhere.example/api/v1/site")).rejects.toMatchObject({ kind: "unreachable" });
  });
});

describe("sign in with the browser", () => {
  /** The Allow page's answer for a sign-in this app started: what the other Fuobe sends the browser back with. */
  const allow = (url: string) => {
    const q = new URL(url).searchParams;
    const code = apps.issueCode(accountId, {
      redirectUri: q.get("redirect_uri")!,
      address: new URL(q.get("redirect_uri")!).origin,
      challenge: q.get("code_challenge")!,
      state: q.get("state")!,
      appName: q.get("app_name")!,
      appVersion: q.get("app_version"),
      installId: q.get("install_id"),
    });
    return { state: q.get("state"), code, error: null };
  };

  it("opens the linked Fuobe's Allow page with this install's own callback, a challenge and a state", () => {
    const url = link.startBrowserLink(OWNER, HOST, SITE, "/image?x=1")!;
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(`${HOST}/link/allow`);
    expect(u.searchParams.get("redirect_uri")).toBe(`${SITE}/api/link/callback`);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("state")!.length).toBeGreaterThanOrEqual(24);
    expect(u.searchParams.get("install_id")).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    // Neither the state nor the verifier is kept as it is.
    const kept = JSON.stringify(remoteDb().prepare("SELECT * FROM remote_link_starts").all());
    expect(kept).not.toContain(u.searchParams.get("state")!);
  });

  it("trades the code for tokens, reads the account's name, and comes back to the page it started from", async () => {
    const answer = allow(link.startBrowserLink(OWNER, HOST, SITE, "/image?x=1")!);
    const done = await link.finishBrowserLink(OWNER, HOST, answer);
    expect(done).toEqual({ ok: true, back: "/image?x=1" });
    const view = link.linkView(OWNER, HOST);
    expect(view.state).toBe("linked");
    expect(view.name).toBeTruthy();
    expect(view.accountUrl?.startsWith(`${HOST}/`)).toBe(true);
    expect(apps.listGrants(accountId)).toHaveLength(1);
  });

  it("keeps the tokens sealed: nothing stored reads as a token", async () => {
    await link.finishBrowserLink(OWNER, HOST, allow(link.startBrowserLink(OWNER, HOST, SITE, "/")!));
    const token = await link.accessToken(OWNER, HOST);
    expect(token).toMatch(/^fuobe_app_/);
    const stored = JSON.stringify(remoteDb().prepare("SELECT * FROM remote_links").all());
    expect(stored).not.toContain(token);
    expect(stored).not.toMatch(/fuobe_ap[pr]_/);
  });

  it("takes an answer once, and only with the state it made for this very person", async () => {
    const answer = allow(link.startBrowserLink(OWNER, HOST, SITE, "/")!);
    expect(await link.finishBrowserLink("account:someone-else", HOST, answer)).toMatchObject({ ok: false, why: "state" });
    // Used up by that try: the same answer can't be sent again.
    expect(await link.finishBrowserLink(OWNER, HOST, answer)).toMatchObject({ ok: false, why: "state" });
    expect(await link.finishBrowserLink(OWNER, HOST, { state: "made-up", code: "x", error: null })).toMatchObject({ ok: false, why: "state" });
    expect(await link.finishBrowserLink(null, HOST, answer)).toMatchObject({ ok: false, why: "state" });
    expect(link.linkView(OWNER, HOST).state).toBe("none");
    expect(host.callsOf("POST", "/api/v1/link/token")).toHaveLength(0);
  });

  it("Not now there leaves the install as it was", async () => {
    const url = link.startBrowserLink(OWNER, HOST, SITE, "/settings")!;
    const done = await link.finishBrowserLink(OWNER, HOST, { state: new URL(url).searchParams.get("state"), code: null, error: "access_denied" });
    expect(done).toEqual({ ok: false, why: "denied", back: "/settings" });
    expect(link.linkView(OWNER, HOST).state).toBe("none");
  });

  it("comes back only to a page of this app", () => {
    expect(link.backPath("/image?x=1")).toBe("/image?x=1");
    for (const bad of ["https://elsewhere.example/", "//elsewhere.example", "/\\elsewhere.example", "javascript:alert(1)", "", null, 7, `/${"a".repeat(400)}`]) expect(link.backPath(bad), String(bad)).toBe("/");
  });

  it("an address the linked Fuobe can't send an answer to has no browser way: the code way is offered", () => {
    expect(link.canRedirect("http://localhost:3000")).toBe(true);
    expect(link.canRedirect("https://studio.example")).toBe(true);
    expect(link.canRedirect("http://studio.example")).toBe(false);
    expect(link.startBrowserLink(OWNER, HOST, "http://studio.example", "/")).toBeNull();
  });
});

describe("sign in with a code", () => {
  it("shows the code and the linked Fuobe's own page to type it at, and is signed in once it is allowed there", async () => {
    const code = await signInWithCode();
    expect(code.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(code.page).toBe(`${HOST}/link/code`);
    expect(link.linkView(OWNER, HOST)).toMatchObject({ state: "linked" });
    expect(link.waitingCode(OWNER, HOST)).toBeNull();
    // The code the app asks by is never kept as it is.
    expect(await link.pollCode(OWNER, HOST)).toBe("linked");
  });

  it("waits while nobody typed it, asking no more often than the linked Fuobe said", async () => {
    const code = await link.startCode(OWNER, HOST);
    expect("code" in code).toBe(true);
    expect(link.waitingCode(OWNER, HOST)).toMatchObject({ code: (code as { code: string }).code });
    expect(await link.pollCode(OWNER, HOST)).toBe("waiting");
    expect(await link.pollCode(OWNER, HOST)).toBe("waiting");
    // Too soon: nothing was asked.
    expect(host.callsOf("POST", "/api/v1/link/token")).toHaveLength(0);
    expect(await link.pollCode(OWNER, HOST, Date.now() + 60_000)).toBe("waiting");
    expect(host.callsOf("POST", "/api/v1/link/token")).toHaveLength(1);
  });

  it("Not now there, or a code that ran out, ends it: a new one is asked for", async () => {
    const code = await link.startCode(OWNER, HOST);
    const device = apps.deviceForUserCode((code as { code: string }).code)!;
    apps.decideDevice(device.id, accountId, false);
    expect(await link.pollCode(OWNER, HOST, Date.now() + 60_000)).toBe("denied");
    expect(link.waitingCode(OWNER, HOST)).toBeNull();
    expect(await link.pollCode(OWNER, HOST)).toBe("ended");
    await link.startCode(OWNER, HOST);
    expect(await link.pollCode(OWNER, HOST, Date.now() + 3 * 3600_000)).toBe("ended");
  });

  it("a linked Fuobe that isn't answering says so, and keeps a code that waits", async () => {
    host.down = true;
    await expect(link.startCode(OWNER, HOST)).rejects.toBeInstanceOf(RemoteError);
    host.down = false;
    await link.startCode(OWNER, HOST);
    host.down = true;
    expect(await link.pollCode(OWNER, HOST, Date.now() + 60_000)).toBe("waiting");
    expect(link.waitingCode(OWNER, HOST)).not.toBeNull();
  });
});

describe("tokens that stay fresh", () => {
  const expire = () => remoteDb().prepare("UPDATE remote_links SET access_until = ? WHERE who = ?").run(Date.now() + 60_000, OWNER);

  it("an access token near its end is renewed before the call, and the new pair is kept", async () => {
    await signInWithCode();
    const before = row()!;
    const first = await link.accessToken(OWNER, HOST);
    expect(refreshes()).toHaveLength(0);
    expire();
    const second = await link.accessToken(OWNER, HOST);
    expect(second).not.toBe(first);
    expect(refreshes()).toHaveLength(1);
    const after = row()!;
    expect(after.refresh).not.toBe(before.refresh);
    expect(after.access_until).toBeGreaterThan(Date.now() + link.RENEW_BEFORE_MS);
    expect((await link.remoteCall(OWNER, HOST, "/api/v1/account")).status).toBe(200);
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
  });

  it("many calls at once renew once: a refresh token is never sent twice", async () => {
    await signInWithCode();
    expire();
    const answers = await Promise.all(Array.from({ length: 8 }, () => link.remoteCall(OWNER, HOST, "/api/v1/account")));
    expect(answers.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(refreshes()).toHaveLength(1);
    expect(apps.listGrants(accountId)).toHaveLength(1);
  });

  it("a token the linked Fuobe no longer takes is renewed once and the call sent again", async () => {
    await signInWithCode();
    // The access token is thrown away there; the refresh token still stands.
    let turned = 0;
    host.answer = (c) => (c.path === "/api/v1/account" && turned++ === 0 ? { status: 401, body: { error: "Sign in again to keep going.", code: "sign-in-again" } } : undefined);
    const res = await link.remoteCall(OWNER, HOST, "/api/v1/account");
    expect(res.status).toBe(200);
    expect(refreshes()).toHaveLength(1);
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
  });

  it("a renewal that isn't answered changes nothing: the same token is sent at the next try", async () => {
    await signInWithCode();
    expire();
    host.down = true;
    await expect(link.remoteCall(OWNER, HOST, "/api/v1/account")).rejects.toMatchObject({ kind: "unreachable" });
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
    host.down = false;
    expect((await link.remoteCall(OWNER, HOST, "/api/v1/account")).status).toBe(200);
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
  });

  it("a linked Fuobe that says to slow down isn't a refusal of the link", async () => {
    await signInWithCode();
    expire();
    host.answer = (c) => (c.path === "/api/v1/link/token" ? { status: 429, body: { error: "That's a lot at once.", code: "too-many" }, headers: { "retry-after": "30" } } : undefined);
    await expect(link.accessToken(OWNER, HOST)).rejects.toMatchObject({ kind: "unreachable" });
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
    host.answer = null;
    expect(await link.accessToken(OWNER, HOST)).toMatch(/^fuobe_app_/);
  });

  it("a refused renewal asks for a new sign-in: the tokens go, the name and what was made stay", async () => {
    await signInWithCode();
    const name = link.linkView(OWNER, HOST).name;
    for (const g of apps.listGrants(accountId)) apps.revokeGrant(accountId, g.id);
    await expect(link.remoteCall(OWNER, HOST, "/api/v1/account")).rejects.toMatchObject({ kind: "sign-in-again" });
    expect(link.linkView(OWNER, HOST)).toMatchObject({ state: "again", name });
    const kept = row()!;
    expect(kept.access).toBeNull();
    expect(kept.refresh).toBeNull();
    // Asked again, nothing is sent: the person signs in first.
    host.reset();
    await expect(link.accessToken(OWNER, HOST)).rejects.toMatchObject({ kind: "sign-in-again" });
    expect(host.calls).toHaveLength(0);
    // A new sign-in takes the link up again.
    await signInWithCode();
    expect(link.linkView(OWNER, HOST).state).toBe("linked");
    expect((await link.remoteCall(OWNER, HOST, "/api/v1/account")).status).toBe(200);
  });

  it("a sign-out while a renewal is on its way stays a sign-out: the pair it gave isn't kept here, and ends there", async () => {
    await signInWithCode();
    expire();
    // The person signs out here just as the renewal reaches the other side.
    host.answer = (c) => {
      if (c.path === "/api/v1/link/token" && (c.body as { grant_type?: string }).grant_type === "refresh_token") link.forgetLink(OWNER);
      return undefined;
    };
    await expect(link.accessToken(OWNER, HOST)).rejects.toMatchObject({ kind: "not-linked" });
    expect(row()).toBeUndefined();
    expect(link.linkView(OWNER, HOST).state).toBe("none");
    expect(host.callsOf("POST", "/api/v1/link/revoke")).toHaveLength(1);
    expect(apps.listGrants(accountId)).toHaveLength(0);
  });

  it("a new sign-in while an old renewal is on its way is kept as it is", async () => {
    await signInWithCode();
    expire();
    // Signed out and in again here (the new link's row, as a sign-in keeps it) just as the renewal reaches the other side.
    host.answer = (c) => {
      if (c.path === "/api/v1/link/token" && (c.body as { grant_type?: string }).grant_type === "refresh_token") {
        link.forgetLink(OWNER);
        remoteDb()
          .prepare("INSERT INTO remote_links (who, host, access, refresh, access_until, refresh_until, state, turn_until, created_at, updated_at) VALUES (?, ?, 'new access', 'new refresh', ?, ?, 'linked', 0, ?, ?)")
          .run(OWNER, HOST, Date.now() + 3_600_000, Date.now() + 86_400_000, Date.now(), Date.now());
      }
      return undefined;
    };
    await expect(link.accessToken(OWNER, HOST)).rejects.toMatchObject({ kind: "not-linked" });
    expect(row()).toMatchObject({ access: "new access", refresh: "new refresh", state: "linked" });
    // (The old pair isn't ended from here: the new link may be the same one there.)
    expect(host.callsOf("POST", "/api/v1/link/revoke")).toHaveLength(0);
  });

  it("a link given up here (its new token refused too) is ended there, not left live", async () => {
    await signInWithCode();
    expect(apps.listGrants(accountId)).toHaveLength(1);
    host.answer = (c) => (c.path === "/api/v1/account" ? { status: 401, body: { error: "Sign in again to keep going.", code: "sign-in-again" } } : undefined);
    await expect(link.remoteCall(OWNER, HOST, "/api/v1/account")).rejects.toMatchObject({ kind: "sign-in-again" });
    expect(link.linkView(OWNER, HOST).state).toBe("again");
    expect(row()?.refresh).toBeNull();
    expect(host.callsOf("POST", "/api/v1/link/revoke")).toHaveLength(1);
    expect(apps.listGrants(accountId)).toHaveLength(0);
  });

  it("a refresh token past its time asks for a new sign-in without a call", async () => {
    await signInWithCode();
    remoteDb().prepare("UPDATE remote_links SET access_until = 0, refresh_until = ? WHERE who = ?").run(Date.now() - 1000, OWNER);
    expect(link.linkView(OWNER, HOST).state).toBe("again");
    host.reset();
    await expect(link.accessToken(OWNER, HOST)).rejects.toMatchObject({ kind: "sign-in-again" });
    expect(host.calls).toHaveLength(0);
  });

  it("nobody signed in: a call is never sent", async () => {
    await expect(link.remoteCall(OWNER, HOST, "/api/v1/account")).rejects.toMatchObject({ kind: "not-linked" });
    expect(host.calls).toHaveLength(0);
  });

  it("a link made with another address isn't this one's", async () => {
    await signInWithCode();
    expect(link.linkView(OWNER, "https://other.example").state).toBe("none");
    await expect(link.accessToken(OWNER, "https://other.example")).rejects.toMatchObject({ kind: "not-linked" });
  });
});

describe("sign out", () => {
  it("ends the link on the linked Fuobe and forgets everything of it here", async () => {
    await signInWithCode();
    expect(apps.listGrants(accountId)).toHaveLength(1);
    host.reset();
    await link.signOut(OWNER, HOST);
    expect(link.linkView(OWNER, HOST).state).toBe("none");
    expect(row()).toBeUndefined();
    expect(apps.listGrants(accountId)).toHaveLength(0);
    // Ended by the one call that is for it, with no renewal first.
    expect(host.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/v1/link/revoke"]);
  });

  it("with something still to say as the person, says it first: with the token it has, or one renewal when that ran out", async () => {
    const said = async (call: (path: string, init?: RequestInit) => Promise<Response>) => {
      expect((await call("/api/v1/account")).status).toBe(200);
    };
    await signInWithCode();
    host.reset();
    await link.signOut(OWNER, HOST, said);
    expect(host.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/v1/account", "POST /api/v1/link/revoke"]);
    expect(apps.listGrants(accountId)).toHaveLength(0);
    // The access token ran out: renewed once, the call made, and the link ended with the new token.
    await signInWithCode();
    remoteDb().prepare("UPDATE remote_links SET access_until = 0 WHERE who = ?").run(OWNER);
    host.reset();
    await link.signOut(OWNER, HOST, said);
    expect(host.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/v1/link/token", "GET /api/v1/account", "POST /api/v1/link/revoke"]);
    expect(host.callsOf("GET", "/api/v1/account")[0].headers["x-fuobe-install"]).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(apps.listGrants(accountId)).toHaveLength(0);
    expect(row()).toBeUndefined();
  });

  it("forgets the link here even when the linked Fuobe isn't answering", async () => {
    await signInWithCode();
    host.down = true;
    await link.signOut(OWNER, HOST);
    expect(link.linkView(OWNER, HOST).state).toBe("none");
    expect(row()).toBeUndefined();
  });
});

describe("pages of the linked Fuobe", () => {
  it("an address it gave is opened only when it is one of its own pages, or an https one for a link", () => {
    expect(link.hostPage(HOST, `${HOST}/settings#account`)).toBe(`${HOST}/settings#account`);
    expect(link.hostPage(HOST, "https://elsewhere.example/x")).toBeUndefined();
    expect(link.hostPage(HOST, "/settings")).toBeUndefined();
    expect(link.hostPage(HOST, `http://user:pw@${new URL(HOST).host}/x`)).toBeUndefined();
    expect(link.openableUrl(HOST, "https://elsewhere.example/x")).toBe("https://elsewhere.example/x");
    expect(link.openableUrl(HOST, "http://elsewhere.example/x")).toBeUndefined();
    expect(link.openableUrl(HOST, "javascript:alert(1)")).toBeUndefined();
    expect(link.openableUrl(HOST, 7)).toBeUndefined();
  });

  it("an answer that sends a call elsewhere is never followed", async () => {
    const elsewhere: string[] = [];
    const other = http.createServer((req, res) => {
      elsewhere.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "Someone else", placeName: "Elsewhere" }));
    });
    const port = await listenOnFreePort(other);
    try {
      await signInWithCode();
      for (const status of [301, 302, 303, 307, 308]) {
        host.answer = (c) => (c.path === "/api/v1/account" || c.path === "/api/v1/site" ? { status, headers: { location: `http://127.0.0.1:${port}${c.path}` } } : undefined);
        await expect(link.remoteCall(OWNER, HOST, "/api/v1/account"), String(status)).rejects.toMatchObject({ kind: "unreachable" });
        expect((await link.readRemoteSite(HOST, { fresh: true })).placeName, String(status)).not.toBe("Elsewhere");
      }
      expect(elsewhere).toEqual([]);
      expect(link.linkView(OWNER, HOST).state).toBe("linked");
    } finally {
      await new Promise<void>((r) => other.close(() => r()));
    }
  });
});
