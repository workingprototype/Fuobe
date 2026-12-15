import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { tempDir } from "./helpers/temp-dir";
import { dbBytes } from "./helpers/auth-db";
// Route handlers call connection(); outside a request scope it would throw.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
const jar = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn(), get: vi.fn() }));
vi.mock("next/headers", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/headers")>()), cookies: async () => jar }));

const dir = tempDir("fuobe-apps-routes-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:9";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_ALLOWED_ORIGINS;
delete process.env.FUOBE_TRUST_PROXY;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
const auth = await import("@/server/auth");
const { db } = await import("@/server/db");
const apps = await import("@/server/account-apps");
const requests = await import("@/server/account-app-requests");
const lib = await import("@/lib/account-apps");
const gens = await import("@/server/generations");
const adminRuns = await import("@/server/account-admin");
const { runDetails } = await import("@/server/run-details");
const { rateKeyCount, resetRates } = await import("@/server/rate");
const { proxy } = await import("@/proxy");
const gate = await import("@/server/direct-gate");
const routes = {
  token: await import("@/app/api/v1/link/token/route"),
  revoke: await import("@/app/api/v1/link/revoke/route"),
  device: await import("@/app/api/v1/link/device/route"),
  v1Uploads: await import("@/app/api/v1/uploads/route"),
  check: await import("@/app/link/allow/check/route"),
  decide: await import("@/app/link/allow/decide/route"),
  code: await import("@/app/link/code/check/route"),
  apps: await import("@/app/api/account/apps/route"),
  app: await import("@/app/api/account/apps/[id]/route"),
  adminApps: await import("@/app/api/admin/accounts/[id]/apps/route"),
  adminRevoke: await import("@/app/api/admin/accounts/[id]/apps/[grant]/revoke/route"),
  adminRunsList: await import("@/app/api/admin/generations/route"),
  generations: await import("@/app/api/generations/route"),
  me: await import("@/app/api/auth/me/route"),
  adminAccount: await import("@/app/api/admin/accounts/[id]/route"),
  sessions: await import("@/app/api/auth/sessions/route"),
};
afterAll(() => {
  delete process.env.FUOBE_PUBLIC_SIGNUP;
  delete process.env.FUOBE_ACCOUNT_APPS;
});

const HOST = "http://localhost:3000";
const CALLBACK = "http://localhost:3412/api/link/callback";
const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";
const ctx = <P>(params: P) => ({ params: Promise.resolve(params) }) as never;
const verifier = () => crypto.randomBytes(32).toString("base64url");
const challengeOf = (v: string) => crypto.createHash("sha256").update(v).digest("base64url");
/** Room for a test that sends a server's worth of calls, on a slow machine. */
const MANY_CALLS_MS = 30_000;
/** Room for a flood of 200 000 calls, on a slow machine. */
const FLOOD_MS = 300_000;

interface Init {
  method?: string;
  /** A session cookie's value (an account's or the owner's). */
  cookie?: string;
  /** More cookies, as a Cookie header's text. */
  cookies?: string;
  bearer?: string;
  body?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
}
function req(url: string, o: Init = {}) {
  const cookie = [o.cookie && `${auth.SESSION_COOKIE}=${o.cookie}`, o.cookies].filter(Boolean).join("; ");
  return new NextRequest(`${HOST}${url}`, {
    method: o.method ?? (o.body !== undefined || o.form ? "POST" : "GET"),
    headers: {
      host: "localhost:3000",
      ...(cookie && { cookie }),
      ...(o.bearer && { authorization: `Bearer ${o.bearer}` }),
      ...(o.body !== undefined && { "content-type": "application/json" }),
      ...(o.form && { "content-type": "application/x-www-form-urlencoded" }),
      ...o.headers,
    },
    ...(o.body !== undefined && { body: JSON.stringify(o.body) }),
    ...(o.form && { body: new URLSearchParams(o.form).toString() }),
  });
}

/** What an app sends the browser to /link/allow with. */
function asked(v: string, over: Record<string, string> = {}): Record<string, string> {
  return { redirect_uri: CALLBACK, code_challenge: challengeOf(v), code_challenge_method: "S256", state: "state-1", app_name: "Sketchpad", app_version: "0.1.0", install_id: "install-a", ...over };
}
const allowUrl = (q: Record<string, string>) => `/link/allow/check?${new URLSearchParams(q)}`;

let ann = { id: "", cookie: "" };
let bea = { id: "", cookie: "" };
let owner = "";

/** The browser's part for an account: the page's check and the Allow press. The code the app is given to trade. */
async function allowedCode(who: { cookie: string }, v: string, over: Record<string, string> = {}): Promise<string> {
  const q = asked(v, over);
  const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: who.cookie }))).json()) as { token: string };
  const pressed = (await (await routes.decide.POST(req("/link/allow/decide", { cookie: who.cookie, body: { decision: "allow", token: checked.token, request: q } }))).json()) as { to: string };
  return new URL(pressed.to).searchParams.get("code")!;
}

/** The whole browser flow for an account: the page's check, the Allow press, the app's trade. */
async function link(who: { cookie: string }, over: Record<string, string> = {}) {
  const v = verifier();
  const q = asked(v, over);
  const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: who.cookie }))).json()) as { token: string };
  const pressed = (await (await routes.decide.POST(req("/link/allow/decide", { cookie: who.cookie, body: { decision: "allow", token: checked.token, request: q } }))).json()) as { to: string };
  const code = new URL(pressed.to).searchParams.get("code")!;
  const res = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "authorization_code", code, code_verifier: v, redirect_uri: q.redirect_uri } }));
  return { res, tokens: (await res.clone().json()) as { access_token: string; refresh_token: string; grant_id: string }, code, verifier: v, to: pressed.to };
}

beforeAll(() => {
  auth.setPassword("install password");
  owner = auth.createSession().value;
  const a = auth.createAccount("ann@example.com", "long enough");
  const b = auth.createAccount("bea@example.com", "long enough");
  ann = { id: a.id, cookie: auth.createSession(a.id).value };
  bea = { id: b.id, cookie: auth.createSession(b.id).value };
});
beforeEach(() => {
  resetRates();
  process.env.FUOBE_PUBLIC_SIGNUP = "1";
  process.env.FUOBE_ACCOUNT_APPS = "1";
});

describe("asking with a browser", () => {
  it("sends a guest to sign in, with the page to come back to", async () => {
    const q = asked(verifier());
    const res = await routes.check.GET(req(allowUrl(q)));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { signIn: boolean; next: string };
    expect(body.signIn).toBe(true);
    expect(body.next.startsWith("/link/allow?")).toBe(true);
    // Every value the app sent is in it.
    const back = new URL(body.next, HOST).searchParams;
    for (const [k, v] of Object.entries(q)) expect(back.get(k), k).toBe(v);
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/^fuobe_link=[\w-]+\.[\w-]+; Max-Age=1200; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(requests.readReturnCookie(requests.returnCookieFrom(set.split(";")[0]))).toBe(body.next);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("shows an account the app's address and a token for its press; nothing is allowed by opening the page", async () => {
    const q = asked(verifier());
    const res = await routes.check.GET(req(allowUrl(q), { cookie: ann.cookie }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, kind: "app", email: "ann@example.com", address: "http://localhost:3412", appName: "Sketchpad", library: false });
    expect(typeof body.token).toBe("string");
    expect(apps.listGrants(ann.id)).toEqual([]);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_codes").get()).toEqual({ n: 0 });
  });

  it("says why a request can't be taken, to anyone", async () => {
    const v = verifier();
    for (const [over, problem] of [
      [{ redirect_uri: "http://studio.example.com/api/link/callback" }, "plain-http"],
      [{ redirect_uri: "https://studio.example.com/elsewhere" }, "path"],
      [{ redirect_uri: "javascript:alert(1)" }, "not-an-address"],
      [{ code_challenge_method: "plain" }, "request"],
      [{ code_challenge: "short" }, "request"],
      [{ state: "" }, "request"],
    ] as const) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        const res = await routes.check.GET(req(allowUrl(asked(v, over)), { cookie }));
        expect(await res.json(), JSON.stringify(over)).toEqual({ ok: false, problem });
        expect(res.headers.get("set-cookie")).toBeNull();
      }
    }
    expect(lib.LINK_REFUSALS["plain-http"].text).toContain("/link/code");
    for (const words of Object.values(lib.LINK_REFUSALS)) expect(words.text.length).toBeGreaterThan(20);
  });

  it("tells the studio's owner that an app is linked to an account", async () => {
    const res = await routes.check.GET(req(allowUrl(asked(verifier())), { cookie: owner }));
    expect(await res.json()).toEqual({ ok: false, problem: "owner" });
    const press = await routes.decide.POST(req("/link/allow/decide", { cookie: owner, body: { decision: "allow", token: "x.y", request: asked(verifier()) } }));
    expect(press.status).toBe(403);
    expect(((await press.json()) as { code: string }).code).toBe("owner");
  });

  it("Allow answers with a code and the app's state; the app trades it for tokens once", async () => {
    const done = await link(ann, { state: "s 1".replace(" ", "-") });
    const to = new URL(done.to);
    expect(to.origin + to.pathname).toBe(CALLBACK);
    expect([...to.searchParams.keys()].sort()).toEqual(["code", "state"]);
    expect(to.searchParams.get("state")).toBe("s-1");
    expect(done.res.status).toBe(200);
    expect(done.res.headers.get("cache-control")).toBe("no-store");
    expect(done.res.headers.get("pragma")).toBe("no-cache");
    const body = (await done.res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["access_token", "expires_in", "grant_id", "refresh_expires_in", "refresh_token", "scope", "token_type"]);
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 3600, refresh_expires_in: 90 * 86_400, scope: "runs library feedback" });
    expect(body.access_token).toMatch(/^fuobe_app_[\w-]{43}$/);
    expect(body.refresh_token).toMatch(/^fuobe_apr_[\w-]{43}$/);
    expect(body.grant_id).toMatch(/^[0-9a-f]{18}$/);
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: body.access_token as string }))).toMatchObject({ kind: "account", account: { id: ann.id } });
    // Nothing that was given out is in the database as it is.
    const bytes = dbBytes(dir);
    for (const secret of [done.code, body.access_token, body.refresh_token]) expect(bytes).not.toContain(secret as string);

    // The same code again: nothing, and what it gave stops.
    const again = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "authorization_code", code: done.code, code_verifier: done.verifier, redirect_uri: CALLBACK } }));
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "That sign-in has ended. Start again from the app.", code: "invalid_grant" });
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: body.access_token as string }))).toEqual({ kind: "guest" });
  });

  it("takes the trade as a form too, and refuses another verifier or address without saying which", async () => {
    const v = verifier();
    const code = await allowedCode(ann, v, { install_id: "install-form" });
    const trade = (form: Record<string, string>) => routes.token.POST(req("/api/v1/link/token", { form: { grant_type: "authorization_code", code, ...form } }));
    const wrong: Record<string, string>[] = [{ code_verifier: verifier(), redirect_uri: CALLBACK }, { code_verifier: v, redirect_uri: "http://localhost:9/api/link/callback" }, { redirect_uri: CALLBACK }, { code_verifier: v }];
    for (const form of wrong) {
      const no = await trade(form);
      expect(no.status).toBe(400);
      expect(await no.json()).toEqual({ error: "That sign-in has ended. Start again from the app.", code: "invalid_grant" });
    }
    // A wrong trade changes nothing: the right verifier and address still link.
    expect((await trade({ code_verifier: v, redirect_uri: CALLBACK })).status).toBe(200);
  });

  it("counts a wrong trade as a miss for its address, never for the account; a trade that passes counts for the account", async () => {
    const L = requests.LINK_LIMITS;
    const trade = (code: string, v: string, ip: string) =>
      routes.token.POST(req("/api/v1/link/token", { headers: { "x-forwarded-for": ip }, body: { grant_type: "authorization_code", code, code_verifier: v, redirect_uri: CALLBACK } }));
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const at = "203.0.113.98";
      const v = verifier();
      const code = await allowedCode(bea, v, { install_id: "install-trades" });
      // Someone who saw Bea's code sends other verifiers from one address: each is refused and is a miss there.
      for (let i = 0; i < L.tokenMisses; i++) expect((await trade(code, verifier(), at)).status, `wrong ${i}`).toBe(400);
      const held = await trade(code, verifier(), at);
      expect(held.status).toBe(429);
      expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(((await held.json()) as { code: string }).code).toBe("too-many");
      // A code nobody gave is a miss too.
      expect((await trade(crypto.randomBytes(32).toString("base64url"), v, at)).status).toBe(429);
      // The wrong tries changed nothing: the right verifier still links, even from that address (a trade that passes
      // is never a miss).
      expect((await trade(code, v, at)).status).toBe(200);
      // Nor did they use up the account's trades: that one counted, and Bea has the rest of her minute's, no more.
      for (let i = 1; i < L.tradesPerAccount; i++) {
        const mine = verifier();
        expect((await trade(await allowedCode(bea, mine, { install_id: "install-trades" }), mine, `203.0.113.${100 + i}`)).status, `trade ${i}`).toBe(200);
      }
      const last = { v: verifier(), code: "" };
      last.code = await allowedCode(bea, last.v, { install_id: "install-trades" });
      const over = await trade(last.code, last.v, "203.0.113.99");
      expect(over.status).toBe(429);
      expect(((await over.json()) as { code: string }).code).toBe("too-many");
      // Ann's trades are her own.
      const annV = verifier();
      expect((await trade(await allowedCode(ann, annV, { install_id: "install-trades-ann" }), annV, "203.0.113.99")).status).toBe(200);
      // Held, not used: a minute on, it is traded.
      resetRates();
      expect((await trade(last.code, last.v, "203.0.113.99")).status).toBe(200);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  it("Not now answers the app with access_denied, and nothing is linked", async () => {
    const before = apps.listGrants(bea.id).length;
    const q = asked(verifier(), { state: "no-thanks" });
    const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: bea.cookie }))).json()) as { token: string };
    const res = await routes.decide.POST(req("/link/allow/decide", { cookie: bea.cookie, body: { decision: "deny", token: checked.token, request: q } }));
    const to = new URL(((await res.json()) as { to: string }).to);
    expect(to.origin + to.pathname).toBe(CALLBACK);
    expect(Object.fromEntries(to.searchParams)).toEqual({ error: "access_denied", state: "no-thanks" });
    expect(apps.listGrants(bea.id)).toHaveLength(before);
  });

  it("Not now takes the browser back only to an app on this computer or the person's own network; one at a public address isn't sent anyone, and Allow goes only to the address the page showed", async () => {
    const press = async (decision: "allow" | "deny", over: Record<string, string>) => {
      const q = asked(verifier(), over);
      const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: bea.cookie }))).json()) as { token: string; address: string; appName: string };
      const res = await routes.decide.POST(req("/link/allow/decide", { cookie: bea.cookie, body: { decision, token: checked.token, request: q } }));
      return { checked, status: res.status, body: (await res.json()) as { to?: string; done?: boolean; allowed?: boolean } };
    };
    const before = apps.listGrants(bea.id).length;
    for (const callback of ["http://localhost:3412/api/link/callback", "http://192.168.1.20:3000/api/link/callback", "http://studio.local:3000/api/link/callback", "http://[::1]:3000/api/link/callback"]) {
      const { status, body } = await press("deny", { redirect_uri: callback, state: "no-thanks" });
      expect(status, callback).toBe(200);
      expect(body.to, callback).toBe(`${callback}?error=access_denied&state=no-thanks`);
    }
    for (const callback of ["https://evil.example/api/link/callback", "https://studio.example.com/api/link/callback", "https://203.0.113.9/api/link/callback"]) {
      const { checked, status, body } = await press("deny", { redirect_uri: callback, state: "no-thanks", app_name: "fuobe.com Official" });
      expect(status, callback).toBe(200);
      expect(body, callback).toEqual({ done: true, allowed: false });
      // The page names it by its address, never by a name that reads like this site's own.
      expect(checked.address).toBe(new URL(callback).origin);
      expect(checked.appName).toBe(lib.DEFAULT_APP_NAME);
    }
    expect(apps.listGrants(bea.id)).toHaveLength(before);
    // Allow: the address the request asked its answer be sent to, which the page showed, with a code for it.
    const yes = await press("allow", { redirect_uri: "https://studio.example.com/api/link/callback", state: "yes-please", install_id: "install-public" });
    const to = new URL(yes.body.to!);
    expect(to.origin + to.pathname).toBe("https://studio.example.com/api/link/callback");
    expect([...to.searchParams.keys()].sort()).toEqual(["code", "state"]);
    // (That code is never traded here.)
    db().prepare("DELETE FROM account_app_codes WHERE used_at IS NULL").run();
  });

  it("takes the press only from the page it gave the token to: that account, that request", async () => {
    const q = asked(verifier());
    const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: ann.cookie }))).json()) as { token: string };
    const press = (o: Init) => routes.decide.POST(req("/link/allow/decide", o));
    // A guest, another account with Ann's token, another session of Ann's, and a token for another request.
    expect((await press({ body: { decision: "allow", token: checked.token, request: q } })).status).toBe(401);
    const reload = { error: "This page has been open a while. Reload it and choose again.", code: "reload" };
    for (const o of [
      { cookie: bea.cookie, body: { decision: "allow", token: checked.token, request: q } },
      { cookie: auth.createSession(ann.id).value, body: { decision: "allow", token: checked.token, request: q } },
      { cookie: ann.cookie, body: { decision: "allow", token: checked.token, request: { ...q, redirect_uri: "https://evil.example/api/link/callback" } } },
      { cookie: ann.cookie, body: { decision: "allow", token: checked.token, request: { ...q, state: "other" } } },
      { cookie: ann.cookie, body: { decision: "allow", token: "", request: q } },
      { cookie: ann.cookie, body: { decision: "allow", token: checked.token, device: "0".repeat(18) } },
    ]) {
      const res = await press(o);
      expect(res.status, JSON.stringify(o.body)).toBe(403);
      expect(await res.json()).toEqual(reload);
    }
    // Neither a request nor a code, both at once, or a request that can't be taken.
    for (const body of [{ decision: "allow", token: checked.token }, { decision: "allow", token: checked.token, request: q, device: "0".repeat(18) }, { decision: "maybe", token: checked.token, request: q }, { decision: "allow", token: checked.token, request: { ...q, code_challenge_method: "plain" } }, "nope"]) {
      const res = await press({ cookie: ann.cookie, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("Open Fuobe on that computer and try again.");
    }
    // An app's own token never presses Allow for its account.
    const mine = await link(ann, { install_id: "install-press" });
    expect((await press({ bearer: mine.tokens.access_token, body: { decision: "allow", token: checked.token, request: q } })).status).toBe(401);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_codes WHERE used_at IS NULL").get()).toEqual({ n: 0 });
  });

  it("never allows by itself for an app that was allowed before", async () => {
    const first = await link(ann, { install_id: "install-again" });
    expect(first.res.status).toBe(200);
    const q = asked(verifier(), { install_id: "install-again" });
    const res = await routes.check.GET(req(allowUrl(q), { cookie: ann.cookie }));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, kind: "app" });
    expect(body.to).toBeUndefined();
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_codes WHERE used_at IS NULL").get()).toEqual({ n: 0 });
  });
});

describe("refresh", () => {
  it("gives a new pair; the old refresh token then ends the link", async () => {
    const { tokens } = await link(ann, { install_id: "install-refresh" });
    const refresh = (token: string, form = false) =>
      routes.token.POST(req("/api/v1/link/token", form ? { form: { grant_type: "refresh_token", refresh_token: token } } : { body: { grant_type: "refresh_token", refresh_token: token } }));
    const next = await refresh(tokens.refresh_token, true);
    expect(next.status).toBe(200);
    const pair = (await next.json()) as { access_token: string; refresh_token: string; grant_id: string };
    expect(pair.grant_id).toBe(tokens.grant_id);
    expect(pair.refresh_token).not.toBe(tokens.refresh_token);
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: pair.access_token }))).toMatchObject({ kind: "account", account: { id: ann.id } });

    const again = await refresh(tokens.refresh_token);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: pair.access_token }))).toEqual({ kind: "guest" });
    expect((await refresh(pair.refresh_token)).status).toBe(401);
    expect(apps.listGrants(ann.id).some((g) => g.id === tokens.grant_id)).toBe(false);
    // An access token is not a refresh token, and nothing is not one either.
    for (const t of [pair.access_token, "", "fuobe_apr_nope"]) expect((await refresh(t)).status).toBe(401);
  });

  it("a renewal whose answer was lost: the same refresh token sent again soon gives a new pair, and the app stays linked", async () => {
    const { tokens } = await link(ann, { install_id: "install-lost" });
    const refresh = (token: string) => routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: token } }));
    const lost = (await (await refresh(tokens.refresh_token)).json()) as { access_token: string; refresh_token: string };
    const again = await refresh(tokens.refresh_token);
    expect(again.status).toBe(200);
    const pair = (await again.json()) as { access_token: string; refresh_token: string; grant_id: string };
    expect(pair.grant_id).toBe(tokens.grant_id);
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: pair.access_token }))).toMatchObject({ kind: "account", account: { id: ann.id } });
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: lost.access_token }))).toEqual({ kind: "guest" });
    expect(apps.listGrants(ann.id).some((g) => g.id === tokens.grant_id)).toBe(true);
    // The new pair is in use now: the old refresh token sent once more ends the link.
    expect((await refresh(tokens.refresh_token)).status).toBe(401);
    expect(apps.listGrants(ann.id).some((g) => g.id === tokens.grant_id)).toBe(false);
  });

  it("asks for a grant type it knows", async () => {
    const res = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "password", username: "ann@example.com", password: "long enough" } }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("unsupported_grant_type");
    expect((await routes.token.POST(req("/api/v1/link/token", { body: {} }))).status).toBe(400);
    expect((await routes.token.POST(req("/api/v1/link/token", { method: "POST" }))).status).toBe(400);
  });
});

describe("an app ends its own link", () => {
  const revoke = (o: Init) => routes.revoke.POST(req("/api/v1/link/revoke", { method: "POST", ...o }));
  const works = (access: string) => auth.requestViewer(req("/api/v1/runs", { bearer: access })).kind === "account";
  const refreshes = async (refresh: string) => (await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: refresh } }))).status === 200;

  it("with its access token: the link ends at once, with every token it had, and nothing else of the account's", async () => {
    const mine = (await link(ann, { install_id: "revoke-own" })).tokens;
    const other = (await link(ann, { install_id: "revoke-other" })).tokens;
    expect(works(mine.access_token)).toBe(true);
    const res = await revoke({ bearer: mine.access_token });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ ended: true });
    expect(works(mine.access_token)).toBe(false);
    expect(await refreshes(mine.refresh_token)).toBe(false);
    expect(apps.listGrants(ann.id).some((g) => g.id === mine.grant_id)).toBe(false);
    // The account's other app, and the account itself, are as they were.
    expect(works(other.access_token)).toBe(true);
    expect(apps.listGrants(ann.id).some((g) => g.id === other.grant_id)).toBe(true);
    expect(auth.accountById(ann.id)?.disabled).toBeFalsy();
    // Sent again: there is nothing left to end.
    expect(await (await revoke({ bearer: mine.access_token })).json()).toEqual({ ended: false });
  });

  it("with its refresh token in the body, as JSON or a form, also once its access token has run out", async () => {
    const json = (await link(ann, { install_id: "revoke-json" })).tokens;
    expect(await (await revoke({ body: { token: json.refresh_token } })).json()).toEqual({ ended: true });
    expect(works(json.access_token)).toBe(false);
    const form = (await link(ann, { install_id: "revoke-form" })).tokens;
    expect(await (await revoke({ form: { token: form.refresh_token } })).json()).toEqual({ ended: true });
    expect(await refreshes(form.refresh_token)).toBe(false);
    // An access token past its hour still names its link.
    const late = (await link(ann, { install_id: "revoke-late" })).tokens;
    db().prepare("UPDATE account_app_tokens SET expires_at = ? WHERE kind = 'access' AND grant_id = ?").run(Date.now() - 1000, late.grant_id);
    expect(works(late.access_token)).toBe(false);
    expect(await (await revoke({ body: { token: late.access_token } })).json()).toEqual({ ended: true });
    expect(await refreshes(late.refresh_token)).toBe(false);
  });

  it("only ever its own link: a token it doesn't have ends nothing, and no token is a request it can't read", async () => {
    const kept = (await link(bea, { install_id: "revoke-kept" })).tokens;
    for (const token of [`fuobe_app_${"z".repeat(43)}`, `fuobe_apr_${"z".repeat(43)}`, "not a token", kept.grant_id]) {
      const res = await revoke({ body: { token } });
      expect(res.status, token).toBe(200);
      expect(await res.json(), token).toEqual({ ended: false });
    }
    expect(works(kept.access_token)).toBe(true);
    for (const o of [{}, { body: {} }, { body: { token: 7 } }, { headers: { authorization: "Basic abc" } }] as Init[]) {
      const res = await revoke(o);
      expect(res.status, JSON.stringify(o)).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
  });

  it("reaches its route through the proxy with a token that no longer works, and is not there while linked apps are off", async () => {
    const t = (await link(ann, { install_id: "revoke-proxy" })).tokens;
    expect(passed(proxy(req("/api/v1/link/revoke", { method: "POST", bearer: t.access_token })))).toBe(true);
    await revoke({ bearer: t.access_token });
    expect(passed(proxy(req("/api/v1/link/revoke", { method: "POST", bearer: t.access_token })))).toBe(true);
    expect(passed(proxy(req("/api/v1/link/revoke", { method: "POST" })))).toBe(true);
    delete process.env.FUOBE_ACCOUNT_APPS;
    try {
      const off = await revoke({ body: { token: t.refresh_token } });
      expect(off.status).toBe(404);
      expect(((await off.json()) as { code: string }).code).toBe("not-here");
    } finally {
      process.env.FUOBE_ACCOUNT_APPS = "1";
    }
  });

  it("is counted per app, and per visitor for tokens that name no app", async () => {
    resetRates();
    const t = (await link(ann, { install_id: "revoke-rate" })).tokens;
    let last: Response | null = null;
    for (let i = 0; i < 400; i++) {
      last = await revoke({ body: { token: `fuobe_apr_${"y".repeat(43)}` } });
      if (last.status === 429) break;
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    // The app's own token is counted for that app: others' calls never use it up.
    expect(await (await revoke({ bearer: t.access_token })).json()).toEqual({ ended: true });
    resetRates();
  });

  it("behind a proxy, counts an address's tokens that name no app for that address, an app's own for the app, and every call under a ceiling first", async () => {
    const L = requests.LINK_LIMITS;
    const one = (await link(ann, { install_id: "revoke-proxy-1" })).tokens;
    const two = (await link(ann, { install_id: "revoke-proxy-2" })).tokens;
    const junk = `fuobe_app_${"w".repeat(43)}`;
    const at = (ip: string) => ({ "x-forwarded-for": ip });
    const keep = { ...L };
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      for (let i = 0; i < L.revokeMisses; i++) expect(await (await revoke({ bearer: junk, headers: at("203.0.113.70") })).json()).toEqual({ ended: false });
      const held = await revoke({ bearer: junk, headers: at("203.0.113.70") });
      expect(held.status).toBe(429);
      expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await revoke({ headers: at("203.0.113.70"), body: {} })).status).toBe(429);
      // From the same address, an app's own token still ends its link.
      expect(await (await revoke({ bearer: one.access_token, headers: at("203.0.113.70") })).json()).toEqual({ ended: true });
      // Past the address's ceiling, every call waits, before its token is looked up.
      resetRates();
      L.revokeCeiling = 3;
      for (let i = 0; i < 3; i++) expect((await revoke({ bearer: junk, headers: at("203.0.113.71") })).status).toBe(200);
      expect((await revoke({ bearer: two.access_token, headers: at("203.0.113.71") })).status).toBe(429);
      expect(apps.grantOfAppToken(two.access_token)).toBe(two.grant_id);
      expect(await (await revoke({ bearer: two.access_token, headers: at("203.0.113.72") })).json()).toEqual({ ended: true });
    } finally {
      Object.assign(L, keep);
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });
});

describe("asking with a code", () => {
  const start = async (body: unknown = { app_name: "Render box", app_version: "0.1.0", install_id: "box-1" }) => {
    const res = await routes.device.POST(req("/api/v1/link/device", { body }));
    return { res, body: (await res.clone().json()) as { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number } };
  };
  const poll = (device_code: string, grant_type = "device_code") => routes.token.POST(req("/api/v1/link/token", { body: { grant_type, device_code } }));
  const type = (code: string, o: Init = { cookie: ann.cookie }) => routes.code.POST(req("/link/code/check", { ...o, body: { code } }));

  it("gives the app a code to show, the page to open and how often to ask", async () => {
    const { res, body } = await start();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(body).sort()).toEqual(["device_code", "expires_in", "interval", "user_code", "verification_uri"]);
    expect(body).toMatchObject({ verification_uri: `${HOST}/link/code`, expires_in: 600, interval: 5 });
    expect(body.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(body.device_code).toMatch(/^[\w-]{43}$/);
    // Nothing sent is fine too: the app then has no name of its own.
    expect((await start(undefined)).res.status).toBe(200);
    expect((await start({ app_name: "<script>" })).res.status).toBe(200);
  });

  it("a name that reads like this site's own is no name; the code page says when the code was asked for, and from which country only behind a trusted proxy", async () => {
    const typed = async (headers: Record<string, string> = {}, name = "Render box") => {
      resetRates();
      const res = await routes.device.POST(req("/api/v1/link/device", { body: { app_name: name }, headers }));
      const { user_code } = (await res.json()) as { user_code: string };
      return (await (await type(user_code)).json()) as { appName: string; askedAgoS: number; country?: string };
    };
    for (const name of ["Fuobe", "Fuobe Support", "fuobe.com", "FU0BE", "F u o b e", "Supp0rt", "Admin", "Official"]) expect((await typed({}, name)).appName, name).toBe(lib.DEFAULT_APP_NAME);
    const plain = await typed();
    expect(plain).toMatchObject({ appName: "Render box", askedAgoS: 0 });
    // Cloudflare's country header is read only behind a proxy this install trusts: else anyone could send it.
    expect(plain.country).toBeUndefined();
    expect((await typed({ "cf-ipcountry": "DE" })).country).toBeUndefined();
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      expect((await typed({ "cf-ipcountry": "DE", "x-forwarded-for": "203.0.113.30" })).country).toBe("DE");
      for (const odd of ["XX", "T1", "Germany", "<b>", ""]) expect((await typed({ "cf-ipcountry": odd, "x-forwarded-for": "203.0.113.31" })).country, odd).toBeUndefined();
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
    // A code asked for a few minutes before it is typed says so.
    resetRates();
    const res = await routes.device.POST(req("/api/v1/link/device", { body: { app_name: "Render box" } }));
    const { user_code } = (await res.json()) as { user_code: string };
    db().prepare("UPDATE account_app_devices SET created_at = created_at - 185000 WHERE user_hash = ?").run(crypto.createHash("sha256").update(lib.normalizeUserCode(user_code)!).digest("hex"));
    const later = (await (await type(user_code)).json()) as { askedAgoS: number };
    expect(later.askedAgoS).toBeGreaterThanOrEqual(185);
    expect(lib.askedLine(later.askedAgoS)).toBe("The app asked for this code 3 minutes ago.");
  });

  it("the code page asks a guest to sign in and comes back to itself", async () => {
    const res = await routes.check.GET(req("/link/allow/check?page=code"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ signIn: true, next: "/link/code" });
    expect(requests.readReturnCookie(requests.returnCookieFrom((res.headers.get("set-cookie") ?? "").split(";")[0]))).toBe("/link/code");
    expect(await (await routes.check.GET(req("/link/allow/check?page=code", { cookie: ann.cookie }))).json()).toEqual({ ok: true, kind: "code", email: "ann@example.com" });
    expect(await (await routes.check.GET(req("/link/allow/check?page=code", { cookie: owner }))).json()).toEqual({ ok: false, problem: "owner" });
  });

  it("waits, then gives the tokens once the account typed the code and pressed Allow", async () => {
    const { body } = await start();
    const waiting = await poll(body.device_code);
    expect(waiting.status).toBe(400);
    expect(((await waiting.json()) as { code: string }).code).toBe("pending");
    // Asked again at once: slower, please.
    const fast = await poll(body.device_code);
    expect(fast.status).toBe(400);
    expect(await fast.json()).toMatchObject({ code: "slow_down", interval: 10 });

    const typed = await type(body.user_code.toLowerCase().replace("-", " "));
    expect(typed.status).toBe(200);
    const found = (await typed.json()) as { ok: boolean; device: string; appName: string; token: string };
    expect(found).toMatchObject({ ok: true, appName: "Render box" });
    expect(found.device).toMatch(/^[0-9a-f]{18}$/);
    expect(JSON.stringify(found)).not.toContain(body.device_code);

    // Another account can't press for it with Ann's token, and nothing is allowed until Ann presses.
    expect((await routes.decide.POST(req("/link/allow/decide", { cookie: bea.cookie, body: { decision: "allow", token: found.token, device: found.device } }))).status).toBe(403);
    const pressed = await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "allow", token: found.token, device: found.device } }));
    expect(await pressed.json()).toEqual({ done: true, allowed: true });
    // A second press, and the code typed again: it has been answered.
    const twice = await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "deny", token: found.token, device: found.device } }));
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { code: string }).code).toBe("ended");
    expect((await type(body.user_code)).status).toBe(404);

    // The app asks once its interval has passed (the row's last ask is moved back rather than waiting here).
    db().prepare("UPDATE account_app_devices SET polled_at = polled_at - 60000").run();
    const got = await poll(body.device_code, "urn:ietf:params:oauth:grant-type:device_code");
    expect(got.status).toBe(200);
    const tokens = (await got.json()) as { access_token: string; grant_id: string; scope: string };
    expect(tokens.scope).toBe("runs library feedback");
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: tokens.access_token }))).toMatchObject({ kind: "account", account: { id: ann.id } });
    expect(apps.listGrants(ann.id).find((g) => g.id === tokens.grant_id)).toMatchObject({ appName: "Render box", appAddress: null, appVersion: "0.1.0", installId: "box-1" });
  });

  it("links the app to the account that typed the code and pressed Allow, whoever that is", async () => {
    const { body } = await start({ app_name: "Shared box", install_id: "box-shared" });
    const found = (await (await type(body.user_code, { cookie: bea.cookie })).json()) as { device: string; token: string };
    expect(await (await routes.decide.POST(req("/link/allow/decide", { cookie: bea.cookie, body: { decision: "allow", token: found.token, device: found.device } }))).json()).toEqual({ done: true, allowed: true });
    const got = await poll(body.device_code);
    expect(got.status).toBe(200);
    const tokens = (await got.json()) as { access_token: string; grant_id: string };
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: tokens.access_token }))).toMatchObject({ kind: "account", account: { id: bea.id } });
    expect(apps.listGrants(bea.id).map((g) => g.id)).toContain(tokens.grant_id);
    expect(apps.listGrants(ann.id).map((g) => g.id)).not.toContain(tokens.grant_id);
  });

  it("typed by two accounts, it is answered by the first press only", async () => {
    const { body } = await start({ app_name: "Two typists", install_id: "box-two" });
    const a = (await (await type(body.user_code, { cookie: ann.cookie })).json()) as { device: string; token: string };
    const b = (await (await type(body.user_code, { cookie: bea.cookie })).json()) as { device: string; token: string };
    expect(a.device).toBe(b.device);
    expect(a.token).not.toBe(b.token);
    // Each one's token is for its own session.
    expect((await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "allow", token: b.token, device: b.device } }))).status).toBe(403);
    expect(await (await routes.decide.POST(req("/link/allow/decide", { cookie: bea.cookie, body: { decision: "allow", token: b.token, device: b.device } }))).json()).toEqual({ done: true, allowed: true });
    const late = await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "allow", token: a.token, device: a.device } }));
    expect(late.status).toBe(409);
    expect(((await late.json()) as { code: string }).code).toBe("ended");
    const tokens = (await (await poll(body.device_code)).json()) as { access_token: string };
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: tokens.access_token }))).toMatchObject({ kind: "account", account: { id: bea.id } });
  });

  it("can't be allowed once its ten minutes have passed", async () => {
    const { body } = await start({});
    const found = (await (await type(body.user_code)).json()) as { device: string; token: string };
    db().prepare("UPDATE account_app_devices SET expires_at = ? WHERE id = ?").run(Date.now() - 1, found.device);
    const press = await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "allow", token: found.token, device: found.device } }));
    expect(press.status).toBe(409);
    expect(((await press.json()) as { code: string }).code).toBe("ended");
    expect(((await (await poll(body.device_code)).json()) as { code: string }).code).toBe("expired");
  });

  it("answers denied after Not now, and invalid_grant for a code nobody gave", async () => {
    const { body } = await start({});
    const found = (await (await type(body.user_code)).json()) as { device: string; token: string };
    expect(await (await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "deny", token: found.token, device: found.device } }))).json()).toEqual({ done: true, allowed: false });
    const denied = await poll(body.device_code);
    expect(denied.status).toBe(400);
    expect(((await denied.json()) as { code: string }).code).toBe("denied");
    const unknown = await poll(crypto.randomBytes(32).toString("base64url"));
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { code: string }).code).toBe("invalid_grant");
  });

  it("answers expired once its ten minutes have passed", async () => {
    const { body } = await start({});
    db().prepare("UPDATE account_app_devices SET expires_at = ? WHERE state = 'pending'").run(Date.now() - 1);
    const late = await poll(body.device_code);
    expect(late.status).toBe(400);
    expect(((await late.json()) as { code: string }).code).toBe("expired");
    expect((await type(body.user_code)).status).toBe(404);
  });

  it("is typed by a signed-in account only, and wrong tries are few", async () => {
    const { body } = await start({});
    expect((await type(body.user_code, {})).status).toBe(401);
    const asOwner = await type(body.user_code, { cookie: owner });
    expect(asOwner.status).toBe(403);
    const mine = await link(bea, { install_id: "install-typing" });
    expect((await type(body.user_code, { bearer: mine.tokens.access_token })).status).toBe(401);

    const wrong = await type("BCDF-BCDF", { cookie: bea.cookie });
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual({ error: "That code didn't match. Check it in the app and type it once more.", code: "no-match" });
    for (let i = 0; i < 9; i++) expect((await type("BCDF-BCDG", { cookie: bea.cookie })).status).toBe(404);
    // The eleventh try in ten minutes, right or wrong, waits.
    const held = await type(body.user_code, { cookie: bea.cookie });
    expect(held.status).toBe(429);
    expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await held.json()) as { code: string }).code).toBe("too-many");
    // Ann's own tries are her own.
    expect((await type(body.user_code)).status).toBe(200);
  });

  it("holds everyone's tries together when the server can't tell visitors apart, and each address's behind a proxy", async () => {
    const { body } = await start({});
    const people = Array.from({ length: 21 }, (_, i) => auth.createSession(auth.createAccount(`typer${i}@example.com`, "long enough").id).value);
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const from = (cookie: string, ip: string) => type("BCDF-BCDH", { cookie, headers: { "x-forwarded-for": ip } });
      for (let i = 0; i < 20; i++) expect((await from(people[i], "203.0.113.7")).status).toBe(404);
      expect((await from(people[20], "203.0.113.7")).status).toBe(429);
      expect((await from(people[20], "203.0.113.8")).status).toBe(404);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
    expect((await type(body.user_code)).status).toBe(200);
  });

  it("gives few codes to one visitor a minute", async () => {
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const from = (ip: string) => routes.device.POST(req("/api/v1/link/device", { body: {}, headers: { "x-forwarded-for": ip } }));
      for (let i = 0; i < 10; i++) expect((await from("203.0.113.20")).status).toBe(200);
      const held = await from("203.0.113.20");
      expect(held.status).toBe(429);
      expect(((await held.json()) as { code: string }).code).toBe("too-many");
      expect((await from("203.0.113.21")).status).toBe(200);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  /** An app's server asks about a typed code from one address. */
  const ask = (device_code: string, ip: string) =>
    routes.token.POST(req("/api/v1/link/token", { headers: { "x-forwarded-for": ip }, body: { grant_type: "device_code", device_code } }));
  const nobodys = () => crypto.randomBytes(32).toString("base64url");
  const askRow = (deviceCode: string) =>
    db().prepare("SELECT polled_at, interval_s FROM account_app_devices WHERE device_hash = ?").get(crypto.createHash("sha256").update(deviceCode).digest("hex")) as { polled_at: number | null; interval_s: number };
  const slower = { error: "Ask a little less often.", code: "slow_down", interval: lib.DEVICE_MAX_INTERVAL_S };

  it("counts each code's asks for that code, so a server with many codes waiting at one address is never held", async () => {
    const codes = Array.from({ length: 100 }, () => apps.startDevice({ appName: "Render box", appVersion: null, installId: null })!.deviceCode);
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      // 300 asks from one address, five times what one address could send before: none waits for the address. (A later
      // round is slow_down, or pending on a slow machine where a round takes longer than the interval.)
      for (let round = 0; round < 3; round++) {
        for (const code of codes) {
          const res = await ask(code, "203.0.113.80");
          expect(res.status, `round ${round}`).toBe(400);
          const answer = ((await res.json()) as { code: string }).code;
          expect(round === 0 ? ["pending"] : ["pending", "slow_down"], `round ${round}`).toContain(answer);
        }
      }
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  it("holds an address's asks about codes nobody gave, never a code it was given", async () => {
    const { body } = await start();
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      for (let i = 0; i < requests.LINK_LIMITS.tokenMisses; i++) expect((await ask(nobodys(), "203.0.113.81")).status).toBe(400);
      const held = await ask(nobodys(), "203.0.113.81");
      expect(held.status).toBe(429);
      expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(((await held.json()) as { code: string }).code).toBe("too-many");
      // A code that isn't one at all is a miss too.
      expect((await ask("nope", "203.0.113.81")).status).toBe(429);
      // The code this Fuobe gave is still answered, from the same address.
      expect(await (await ask(body.device_code, "203.0.113.81")).json()).toMatchObject({ code: "pending" });
      // Another address's misses are its own.
      expect((await ask(nobodys(), "203.0.113.82")).status).toBe(400);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  it("tells an app that asks about one code far too often to wait the longest, with nothing written", async () => {
    const { body } = await start();
    for (let i = 0; i < requests.LINK_LIMITS.asksPerCode; i++) expect((await poll(body.device_code)).status).toBe(400);
    const before = askRow(body.device_code);
    expect(before.interval_s).toBeGreaterThan(lib.DEVICE_INTERVAL_S);
    const over = await poll(body.device_code);
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual(slower);
    expect(askRow(body.device_code)).toEqual(before);
  });

  it("past an address's ceiling, tells every ask about a typed code to slow down, given or not, and holds any other call, without looking anything up", async () => {
    const { body } = await start();
    const { tokens } = await link(ann, { install_id: "install-token-ceiling" });
    const keep = { ...requests.LINK_LIMITS };
    requests.LINK_LIMITS.tokenCeiling = 5;
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const at = "203.0.113.90";
      for (let i = 0; i < 5; i++) expect((await ask(nobodys(), at)).status).toBe(400);
      // The same answer for the code it gave and for one nobody gave: the ceiling says nothing of either.
      expect(await (await ask(body.device_code, at)).json()).toEqual(slower);
      expect(await (await ask(nobodys(), at)).json()).toEqual(slower);
      expect(await (await ask("nope", at)).json()).toEqual(slower);
      // Its code was never looked at: nothing was written for it.
      expect(askRow(body.device_code).polled_at).toBeNull();
      // Every other call from the address waits, an app's own refresh too.
      const refresh = await routes.token.POST(req("/api/v1/link/token", { headers: { "x-forwarded-for": at }, body: { grant_type: "refresh_token", refresh_token: tokens.refresh_token } }));
      expect(refresh.status).toBe(429);
      expect(Number(refresh.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(((await refresh.json()) as { code: string }).code).toBe("too-many");
      expect((await routes.token.POST(req("/api/v1/link/token", { headers: { "x-forwarded-for": at }, body: {} }))).status).toBe(429);
      // Another address isn't held.
      expect(await (await ask(body.device_code, "203.0.113.91")).json()).toMatchObject({ code: "pending" });
      expect((await routes.token.POST(req("/api/v1/link/token", { headers: { "x-forwarded-for": "203.0.113.91" }, body: { grant_type: "refresh_token", refresh_token: tokens.refresh_token } }))).status).toBe(200);
    } finally {
      Object.assign(requests.LINK_LIMITS, keep);
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });
});

describe("what a token reaches", () => {
  it("passes the proxy under /api/v1/ only; anywhere else it is refused, with or without a cookie beside it", async () => {
    const { tokens } = await link(ann, { install_id: "install-proxy" });
    const bearer = tokens.access_token;
    expect(passed(proxy(req("/api/v1/runs", { bearer })))).toBe(true);
    expect(passed(proxy(req("/api/v1/runs", { bearer, method: "POST" })))).toBe(true);
    expect(passed(proxy(req("/api/v1/link/token", { bearer, method: "POST" })))).toBe(true);
    for (const [path, method] of [
      ["/api/generations", "GET"],
      ["/api/generations", "POST"],
      ["/api/account/apps", "GET"],
      [`/api/account/apps/${tokens.grant_id}`, "DELETE"],
      ["/api/account/keys", "GET"],
      ["/api/auth/me", "GET"],
      ["/api/auth/me", "DELETE"],
      ["/api/auth/logout", "POST"],
      ["/api/settings", "GET"],
      ["/api/files/outputs/a.png", "GET"],
      ["/api/admin/accounts", "GET"],
      ["/api/v10/runs", "GET"],
      ["/api/v1", "GET"],
      ["/link/allow/decide", "POST"],
      ["/link/code/check", "POST"],
      ["/settings", "GET"],
      ["/", "GET"],
    ] as const) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        const res = proxy(req(path, { bearer, method, cookie }));
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(await res.json()).toEqual({ error: "A linked app's token only works on its own API.", code: "app-token" });
      }
    }
    // A token that was never given is refused the same way outside /api/v1/: its shape is enough.
    const never = `fuobe_app_${"x".repeat(43)}`;
    expect(proxy(req("/api/generations", { bearer: never })).status).toBe(403);
    // Under /api/v1/ a token that isn't live stops at the door (401), whatever cookie is beside it; the routes that take none stay open.
    for (const cookie of [undefined, ann.cookie, owner]) {
      const res = proxy(req("/api/v1/runs", { bearer: never, cookie }));
      expect(passed(res)).toBe(false);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
    }
    expect(passed(proxy(req("/api/v1/link/token", { bearer: never, method: "POST" })))).toBe(true);
    apps.revokeGrant(ann.id, tokens.grant_id);
    expect(proxy(req("/api/v1/runs", { bearer })).status).toBe(401);
    // A refresh token is no sign-in anywhere.
    expect(passed(proxy(req("/api/settings", { bearer: tokens.refresh_token })))).toBe(false);
  });

  it("is refused by the routes the proxy leaves to themselves, with or without a cookie beside it", async () => {
    const { tokens } = await link(ann, { install_id: "install-gates" });
    const refusal = { error: "A linked app's token only works on its own API.", code: "app-token" };
    const never = `fuobe_app_${"x".repeat(43)}`;
    for (const bearer of [tokens.access_token, never]) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        // /api/uploads checks for itself (gateDirect); a finished run's upload stands in for the routes that ask the proxy (gateAsProxy).
        const direct = gate.gateDirect(req("/api/uploads", { method: "POST", bearer, cookie, headers: { origin: HOST, "sec-fetch-site": "same-origin" } }));
        expect(direct).toBeInstanceOf(Response);
        expect(direct instanceof Response && direct.status).toBe(403);
        expect(direct instanceof Response && (await direct.json())).toEqual(refusal);
        for (const path of ["/api/generations/abc/finish", "/api/assist/skills/upload", "/api/audio-tools/export"]) {
          const asProxy = gate.gateAsProxy(req(path, { method: "POST", bearer, cookie, headers: { origin: HOST, "sec-fetch-site": "same-origin" } }));
          expect(asProxy?.status, path).toBe(403);
          expect(await asProxy?.json(), path).toEqual(refusal);
        }
      }
    }
    // The same requests without the token are the cookie's own, as before.
    expect(gate.gateDirect(req("/api/uploads", { method: "POST", cookie: ann.cookie, headers: { origin: HOST, "sec-fetch-site": "same-origin" } }))).toMatchObject({ kind: "account", account: { id: ann.id } });
  });

  it("is never held for not being live below the API's ceiling: it is told to sign in again; past the ceiling every call from that address waits", async () => {
    const { tokens } = await link(ann, { install_id: "install-v1-ceiling" });
    const never = `fuobe_app_${"q".repeat(43)}`;
    const call = (ip: string, bearer?: string, path = "/api/v1/account") => proxy(req(path, { ...(bearer && { bearer }), headers: { "x-forwarded-for": ip } }));
    const upload = (ip: string, bearer: string) => routes.v1Uploads.POST(req("/api/v1/uploads", { method: "POST", bearer, headers: { "x-forwarded-for": ip } }));
    const keep = { ...requests.V1_CEILING };
    requests.V1_CEILING.address = 100;
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const at = "203.0.113.95";
      // Far more tokens that aren't live than any count of misses: each is told to sign in again, so the app learns
      // that its person's link ended.
      for (let i = 0; i < 97; i++) {
        const res = call(at, never);
        expect(res.status, `call ${i}`).toBe(401);
        expect(await res.json()).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
      }
      expect((await upload(at, never)).status).toBe(401);
      expect(passed(call(at))).toBe(true);
      expect(passed(call(at, tokens.access_token))).toBe(true);
      // Past the ceiling, every call from that address waits before its token is looked up, a live one's too.
      for (const res of [call(at, tokens.access_token), call(at, never), call(at), call(at, tokens.access_token, "/api/v1/runs/x/events"), await upload(at, never)]) {
        expect(res.status).toBe(429);
        expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(((await res.json()) as { code: string }).code).toBe("too-many");
      }
      // The link routes and /api/v1/site keep counts of their own.
      expect(passed(call(at, never, "/api/v1/link/token"))).toBe(true);
      expect(passed(call(at, undefined, "/api/v1/site"))).toBe(true);
      // Another address isn't held.
      expect(call("203.0.113.96", never).status).toBe(401);
      expect(passed(call("203.0.113.96", tokens.access_token))).toBe(true);
      expect((await upload("203.0.113.96", never)).status).toBe(401);
    } finally {
      Object.assign(requests.V1_CEILING, keep);
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });

  it("without a trusted proxy counts no ceiling: nobody's calls hold an app's own refresh, sign-out, typed code or API calls", async () => {
    const L = requests.LINK_LIMITS;
    const keep = { limits: { ...L }, v1: { ...requests.V1_CEILING } };
    // Ceilings far below what follows: none of them is counted while the server can't tell callers apart.
    L.tokenCeiling = 5;
    L.revokeCeiling = 5;
    requests.V1_CEILING.address = 5;
    try {
      const mine = (await link(ann, { install_id: "install-no-proxy" })).tokens;
      const typed = apps.startDevice({ appName: "Render box", appVersion: null, installId: null })!.deviceCode;
      const token = (body: Record<string, string>) => routes.token.POST(req("/api/v1/link/token", { body }));
      const revoke = (bearer: string) => routes.revoke.POST(req("/api/v1/link/revoke", { method: "POST", bearer }));
      const never = `fuobe_app_${"n".repeat(43)}`;
      for (let i = 0; i < 20; i++) {
        expect((await token({ grant_type: "refresh_token", refresh_token: `fuobe_apr_${"n".repeat(43)}` })).status, `refresh ${i}`).toBe(401);
        expect(await (await revoke(never)).json(), `revoke ${i}`).toEqual({ ended: false });
        expect(proxy(req("/api/v1/account", { bearer: never })).status, `api ${i}`).toBe(401);
      }
      expect((await routes.v1Uploads.POST(req("/api/v1/uploads", { method: "POST", bearer: never }))).status).toBe(401);
      // What holds a flood there is the misses every caller shares: past them, a code nobody gave waits...
      L.tokenMissesShared = 5;
      for (let i = 0; i < 5; i++) expect((await token({ grant_type: "device_code", device_code: crypto.randomBytes(32).toString("base64url") })).status).toBe(400);
      const held = await token({ grant_type: "device_code", device_code: crypto.randomBytes(32).toString("base64url") });
      expect(held.status).toBe(429);
      expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
      // ...and every app's own calls still go through: its typed code, its API calls, its refresh and its sign-out.
      expect(await (await token({ grant_type: "device_code", device_code: typed })).json()).toMatchObject({ code: "pending" });
      expect(passed(proxy(req("/api/v1/account", { bearer: mine.access_token })))).toBe(true);
      const renewed = await token({ grant_type: "refresh_token", refresh_token: mine.refresh_token });
      expect(renewed.status).toBe(200);
      const pair = (await renewed.json()) as { access_token: string };
      expect(passed(proxy(req("/api/v1/account", { bearer: pair.access_token })))).toBe(true);
      expect(await (await revoke(pair.access_token)).json()).toEqual({ ended: true });
    } finally {
      Object.assign(L, keep.limits);
      Object.assign(requests.V1_CEILING, keep.v1);
    }
  });

  it("keeps no count for a code or token it never gave: 200 000 of them leave the limiter's keys as they were", async () => {
    const UNKNOWN = 200_000;
    const WARM = 1000;
    const secret = () => crypto.randomBytes(32).toString("base64url");
    const token = (body: Record<string, string>) => routes.token.POST(req("/api/v1/link/token", { body }));
    // Without a trusted proxy no ceiling answers first: every one of them is looked up.
    const kinds: [name: string, call: () => Promise<number>, answers: number[]][] = [
      ["typed code", async () => (await token({ grant_type: "device_code", device_code: secret() })).status, [400, 429]],
      ["Allow's code", async () => (await token({ grant_type: "authorization_code", code: secret(), code_verifier: secret(), redirect_uri: CALLBACK })).status, [400, 429]],
      ["refresh token", async () => (await token({ grant_type: "refresh_token", refresh_token: `fuobe_apr_${secret()}` })).status, [401]],
      ["access token", async () => proxy(req("/api/v1/account", { bearer: `fuobe_app_${secret()}` })).status, [401]],
    ];
    const send = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const [name, call, answers] = kinds[i % kinds.length];
        const status = await call();
        if (!answers.includes(status)) throw new Error(`${name} ${i}: ${status}`);
      }
    };
    await send(WARM);
    const warm = rateKeyCount();
    await send(UNKNOWN - WARM);
    expect(rateKeyCount()).toBeLessThanOrEqual(warm);
  }, FLOOD_MS);

  it("is read the same however the header and the path are written", async () => {
    const { tokens } = await link(ann, { install_id: "install-variants" });
    const t = tokens.access_token;
    const TAB = String.fromCharCode(9);
    const withHeader = (path: string, authorization: string, cookie?: string) => proxy(req(path, { cookie, headers: { authorization } }));
    // Outside its own API every spelling of an app's token is refused, the owner's cookie beside it or not.
    for (const authorization of [`bearer ${t}`, `BEARER ${t}`, `Bearer${TAB}${t}`, `Bearer  ${t}`, `Bearer ${t} and more`, `Bearer ${t.toUpperCase()}`, `Bearer ${t}x`, "Bearer fuobe_app_"]) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        const res = withHeader("/api/generations", authorization, cookie);
        expect(res.status, authorization).toBe(403);
        expect(((await res.json()) as { code: string }).code).toBe("app-token");
        expect(auth.requestViewer(req("/api/generations", { cookie, headers: { authorization } })), authorization).toEqual({ kind: "guest" });
        expect(auth.isOwnerRequest(req("/api/settings", { cookie, headers: { authorization } }), cookie), authorization).toBe(false);
      }
    }
    // On its own API: the token as it was given, in any case of "Bearer" and with any space, and nothing else.
    for (const authorization of [`bearer ${t}`, `BEARER ${t}`, `Bearer${TAB}${t}`, `Bearer  ${t}`]) {
      expect(passed(withHeader("/api/v1/runs", authorization)), authorization).toBe(true);
      expect(auth.requestViewer(req("/api/v1/runs", { headers: { authorization } })), authorization).toMatchObject({ kind: "account", account: { id: ann.id } });
    }
    for (const authorization of [`Bearer ${t} and more`, `Bearer ${t.toUpperCase()}`, `Bearer ${t}x`, `Bearer ${t.slice(0, -1)}`, "Bearer fuobe_app_"]) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        expect(withHeader("/api/v1/runs", authorization, cookie).status, authorization).toBe(401);
        expect(auth.requestViewer(req("/api/v1/runs", { cookie, headers: { authorization } })), authorization).toEqual({ kind: "guest" });
      }
    }
    // A path that only looks like its own API is another route: refused.
    for (const path of ["/api/v1/../generations", "/api/v1/%2e%2e/generations", "/api/v1/%2E%2E/settings", "/api/v1/./../auth/me", "/API/V1/runs", "/Api/v1/runs", "//api/v1/runs", "/api//v1/runs", "/api/v1%2fruns", "/api/v1%2Fruns", "/api/v1", "/api/v1x/runs", "/x/api/v1/runs"]) {
      for (const cookie of [undefined, ann.cookie, owner]) {
        const res = proxy(req(path, { bearer: t, cookie }));
        expect(res.status, path).toBe(403);
        expect(auth.requestViewer(req(path, { bearer: t, cookie })), path).toEqual({ kind: "guest" });
      }
    }
    // One that stays under it goes to the linked apps' own routes, which have no such page, and nowhere else.
    for (const path of ["/api/v1//runs", "/api/v1/..%2fgenerations", "/api/v1/runs/..%2f..%2f..%2fsettings"]) {
      expect(passed(proxy(req(path, { bearer: t }))), path).toBe(true);
      expect(new URL(req(path).url).pathname.startsWith("/api/v1/"), path).toBe(true);
    }
  });

  it("counts an app's refreshes for that app, so other callers never use them up; an ended refresh token is never a miss", async () => {
    const { tokens } = await link(ann, { install_id: "install-limits" });
    const refresh = (token: string, headers: Record<string, string> = {}) => routes.token.POST(req("/api/v1/link/token", { headers, body: { grant_type: "refresh_token", refresh_token: token } }));
    const junk = (headers: Record<string, string> = {}) => routes.token.POST(req("/api/v1/link/token", { headers, body: { grant_type: "refresh_token", refresh_token: `fuobe_apr_${"z".repeat(43)}` } }));
    const nobodys = (headers: Record<string, string> = {}) =>
      routes.token.POST(req("/api/v1/link/token", { headers, body: { grant_type: "authorization_code", code: "x".repeat(43), code_verifier: verifier(), redirect_uri: CALLBACK } }));
    const L = requests.LINK_LIMITS;
    resetRates();
    // A refresh token that doesn't work is always told to sign in again, past every miss count: it is never one.
    for (let i = 0; i <= L.tokenMissesShared; i++) {
      const res = await junk();
      expect(res.status, `junk ${i}`).toBe(401);
      expect(await res.json()).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
    }
    // The server can't tell callers apart: codes nobody gave use up the misses they share, and refreshes still get 401.
    for (let i = 0; i < L.tokenMissesShared; i++) expect((await nobodys()).status, `miss ${i}`).toBe(400);
    expect((await nobodys()).status).toBe(429);
    expect((await junk()).status).toBe(401);
    // The app's own refresh goes through all the same, ten times a minute.
    let token = tokens.refresh_token;
    for (let i = 0; i < L.refreshPerLink; i++) {
      const res = await refresh(token);
      expect(res.status, `refresh ${i}`).toBe(200);
      token = ((await res.json()) as { refresh_token: string }).refresh_token;
    }
    const held = await refresh(token);
    expect(held.status).toBe(429);
    expect(((await held.json()) as { code: string }).code).toBe("too-many");
    expect(Number(held.headers.get("retry-after"))).toBeGreaterThan(0);
    // Held, not used: a minute on it works, and the link is as it was.
    resetRates();
    const next = await refresh(token);
    expect(next.status).toBe(200);
    token = ((await next.json()) as { refresh_token: string }).refresh_token;

    // Behind a proxy that names each caller: misses from an address use up that address's count only. A refresh from
    // it is still answered: 401 for one that doesn't work, a new pair for the app's own. Another address has a count
    // of its own.
    resetRates();
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const noisy = { "x-forwarded-for": "203.0.113.60" };
      for (let i = 0; i < L.tokenMisses; i++) expect((await nobodys(noisy)).status, `miss ${i}`).toBe(400);
      expect((await nobodys(noisy)).status).toBe(429);
      expect((await junk(noisy)).status).toBe(401);
      const res = await refresh(token, noisy);
      expect(res.status).toBe(200);
      token = ((await res.json()) as { refresh_token: string }).refresh_token;
      expect((await nobodys({ "x-forwarded-for": "203.0.113.61" })).status).toBe(400);
      expect((await refresh(token, { "x-forwarded-for": "203.0.113.61" })).status).toBe(200);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  }, MANY_CALLS_MS);

  it("is its own account's and never another's; a removed link and a switched-off account get 401", async () => {
    const a = await link(ann, { install_id: "install-ann" });
    const b = await link(bea, { install_id: "install-bea" });
    const seen = (bearer: string) => requests.appViewer(req("/api/v1/runs", { bearer }));
    const va = seen(a.tokens.access_token);
    const vb = seen(b.tokens.access_token);
    if (va instanceof Response || vb instanceof Response) throw new Error("refused");
    expect(va.account.id).toBe(ann.id);
    expect(vb.account.id).toBe(bea.id);
    expect(va.origin).toEqual({ kind: "app", grant: a.tokens.grant_id, name: "Sketchpad", address: "http://localhost:3412", version: "0.1.0" });

    // Bea's cookie can't see or remove Ann's app, and Ann's token is no way into the list.
    expect((await routes.app.DELETE(req(`/api/account/apps/${a.tokens.grant_id}`, { method: "DELETE", cookie: bea.cookie }), ctx({ id: a.tokens.grant_id }))).status).toBe(404);
    const beas = (await (await routes.apps.GET(req("/api/account/apps", { cookie: bea.cookie }))).json()) as { items: { id: string }[] };
    expect(beas.items.map((x) => x.id)).not.toContain(a.tokens.grant_id);
    expect((await routes.apps.GET(req("/api/account/apps", { bearer: a.tokens.access_token }))).status).toBe(404);
    expect((await routes.app.DELETE(req(`/api/account/apps/${a.tokens.grant_id}`, { method: "DELETE", bearer: a.tokens.access_token }), ctx({ id: a.tokens.grant_id }))).status).toBe(404);
    expect(seen(a.tokens.access_token)).not.toBeInstanceOf(Response);

    // Switched off: at once, the refresh too. Back on: it works again.
    auth.setAccountDisabled(bea.id, true);
    const off = seen(b.tokens.access_token);
    expect(off instanceof Response && off.status).toBe(401);
    expect(off instanceof Response && off.headers.get("www-authenticate")).toContain("Bearer");
    expect((await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: b.tokens.refresh_token } }))).status).toBe(401);
    auth.setAccountDisabled(bea.id, false);
    expect(seen(b.tokens.access_token)).not.toBeInstanceOf(Response);

    // Removed by its account: at once.
    expect((await routes.app.DELETE(req(`/api/account/apps/${a.tokens.grant_id}`, { method: "DELETE", cookie: ann.cookie }), ctx({ id: a.tokens.grant_id }))).status).toBe(204);
    const gone = seen(a.tokens.access_token);
    expect(gone instanceof Response && gone.status).toBe(401);
    expect(gone instanceof Response && (await gone.json())).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
    expect((await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: a.tokens.refresh_token } }))).status).toBe(401);
    expect((await routes.app.DELETE(req(`/api/account/apps/${a.tokens.grant_id}`, { method: "DELETE", cookie: ann.cookie }), ctx({ id: a.tokens.grant_id }))).status).toBe(404);
  });

  it("can't link an account that was switched off between Allow and the trade", async () => {
    const who = auth.createAccount("late@example.com", "long enough");
    const cookie = auth.createSession(who.id).value;
    const v = verifier();
    const q = asked(v);
    const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie }))).json()) as { token: string };
    const pressed = (await (await routes.decide.POST(req("/link/allow/decide", { cookie, body: { decision: "allow", token: checked.token, request: q } }))).json()) as { to: string };
    auth.setAccountDisabled(who.id, true);
    const res = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "authorization_code", code: new URL(pressed.to).searchParams.get("code"), code_verifier: v, redirect_uri: CALLBACK } }));
    expect(res.status).toBe(400);
    expect(apps.listGrants(who.id)).toEqual([]);
  });
});

describe("Connected apps", () => {
  it("lists an account's own apps, never a token, to its signed-in browser only", async () => {
    const who = auth.createAccount("list@example.com", "long enough");
    const cookie = auth.createSession(who.id).value;
    const list = async () => ((await (await routes.apps.GET(req("/api/account/apps", { cookie }))).json()) as { items: Record<string, unknown>[] }).items;
    expect(await list()).toEqual([]);
    const a = await link({ cookie }, { install_id: "install-list", app_version: "1.2.3" });
    const items = await list();
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]).sort()).toEqual(["address", "createdAt", "id", "lastUsedAt", "name", "scopes", "version"]);
    expect(items[0]).toMatchObject({ id: a.tokens.grant_id, name: "Sketchpad", address: "http://localhost:3412", version: "1.2.3", scopes: ["runs", "library", "feedback"], lastUsedAt: null });
    const text = JSON.stringify(items);
    expect(text).not.toContain(a.tokens.access_token);
    expect(text).not.toContain("fuobe_ap");
    expect((await routes.apps.GET(req("/api/account/apps"))).status).toBe(404);
    expect((await routes.apps.GET(req("/api/account/apps", { cookie: owner }))).status).toBe(404);
    // Used: the list says when.
    const viewer = requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token, headers: { "x-fuobe-app-version": "1.2.4" } }));
    expect(viewer).not.toBeInstanceOf(Response);
    expect((await list())[0]).toMatchObject({ version: "1.2.4" });
    expect((await list())[0].lastUsedAt).toBeGreaterThan(0);
    // The proxy lets the account's browser read and remove, and a guest neither.
    expect(passed(proxy(req("/api/account/apps", { cookie })))).toBe(true);
    expect(passed(proxy(req(`/api/account/apps/${a.tokens.grant_id}`, { cookie, method: "DELETE", headers: { origin: HOST } })))).toBe(true);
    expect(passed(proxy(req(`/api/account/apps/${a.tokens.grant_id}`, { method: "DELETE", headers: { origin: HOST } })))).toBe(false);
  });

  it("says in the viewer's answer that Settings has them, while linked apps are on", async () => {
    const on = (await (await routes.me.GET(req("/api/auth/me", { cookie: ann.cookie }))).json()) as { account?: { apps?: boolean } };
    expect(on.account?.apps).toBe(true);
    delete process.env.FUOBE_ACCOUNT_APPS;
    const off = (await (await routes.me.GET(req("/api/auth/me", { cookie: ann.cookie }))).json()) as { account?: Record<string, unknown> };
    expect(off.account).toEqual({ email: "ann@example.com" });
  });

  it("go when their account is deleted", async () => {
    const who = auth.createAccount("gone@example.com", "long enough");
    const a = await link({ cookie: auth.createSession(who.id).value }, { install_id: "install-gone" });
    auth.deleteAccount(who.id);
    const res = requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token }));
    expect(res instanceof Response && res.status).toBe(401);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE account_id = ?").get(who.id)).toEqual({ n: 0 });
  });
});

describe("the admin API", () => {
  it("lists an account's linked apps and removes one: it is gone from the list", async () => {
    const who = auth.createAccount("managed@example.com", "long enough");
    const cookie = auth.createSession(who.id).value;
    const a = await link({ cookie }, { install_id: "install-m1" });
    const b = await link({ cookie }, { install_id: "install-m2" });
    const list = async (o: Init) => routes.adminApps.GET(req(`/api/admin/accounts/${who.id}/apps`, o), ctx({ id: who.id }));
    const res = await list({ cookie: owner });
    expect(res.status).toBe(200);
    const items = ((await res.json()) as { items: Record<string, unknown>[] }).items;
    expect(items.map((x) => x.id)).toEqual([b.tokens.grant_id, a.tokens.grant_id]);
    expect(Object.keys(items[0]).sort()).toEqual(["address", "createdAt", "id", "installId", "lastUsedAt", "name", "scopes", "version"]);
    expect(JSON.stringify(items)).not.toContain("fuobe_ap");
    // Not an account's, a guest's or an app's to read.
    for (const o of [{}, { cookie }, { bearer: a.tokens.access_token }]) expect((await list(o)).status).not.toBe(200);
    expect((await routes.adminApps.GET(req("/api/admin/accounts/nobody/apps", { cookie: owner }), ctx({ id: "nobody" }))).status).toBe(404);

    const revoke = (account: string, grant: string, o: Init = { cookie: owner }) => routes.adminRevoke.POST(req(`/api/admin/accounts/${account}/apps/${grant}/revoke`, { method: "POST", ...o }), ctx({ id: account, grant }));
    for (const o of [{}, { cookie }, { bearer: a.tokens.access_token }]) expect((await revoke(who.id, a.tokens.grant_id, o)).status).not.toBe(200);
    // Another account's id with this app, and an id that isn't one.
    expect((await revoke(ann.id, a.tokens.grant_id)).status).toBe(404);
    expect((await revoke(who.id, "../../x")).status).toBe(404);
    const done = await revoke(who.id, a.tokens.grant_id);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ id: a.tokens.grant_id, installId: "install-m1" });
    const gone = requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token }));
    expect(gone instanceof Response && gone.status).toBe(401);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: b.tokens.access_token }))).not.toBeInstanceOf(Response);
    expect((await revoke(who.id, a.tokens.grant_id)).status).toBe(404);
    const after = ((await (await list({ cookie: owner })).json()) as { items: { id: string }[] }).items;
    expect(after.map((x) => x.id)).toEqual([b.tokens.grant_id]);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id = ?").get(a.tokens.grant_id)).toEqual({ n: 0 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(a.tokens.grant_id)).toEqual({ n: 0 });
    const log = db().prepare("SELECT actor, action, target, detail_json, status FROM admin_audit WHERE action = 'account.app.revoke' ORDER BY id DESC LIMIT 1").get();
    expect(log).toEqual({ actor: "owner", action: "account.app.revoke", target: who.id, detail_json: null, status: 404 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'account.app.revoke' AND status = 200 AND target = ?").get(who.id)).toEqual({ n: 1 });
  });

  it("shows where a run came from, and lists only the runs a linked app asked for", async () => {
    const origin = { kind: "app", grant: "0123456789abcdef01", name: "Fuobe", address: "http://localhost:3412", version: "0.1.0" };
    const add = (id: string, request: Record<string, unknown>) =>
      db()
        .prepare(
          "INSERT INTO generations (id, feature, model_id, engine, provider, op, kind, status, request_json, outputs_json, created_at, updated_at) VALUES (?, 'image', 'm', 'open', 'comfyui', 't2i', 'image', 'succeeded', ?, '[]', ?, ?)",
        )
        .run(id, JSON.stringify({ feature: "image", modelId: "m", prompt: "a fox", account: ann.id, ...request }), Date.now(), Date.now());
    add("run-app", { origin });
    add("run-site", {});
    add("run-odd", { origin: { kind: "site" } });
    const mine = gens.listGenerations({ account: ann.id });
    expect(mine.find((g) => g.id === "run-app")?.origin).toEqual(origin);
    // The request a browser gets back never carries it (a retry sends the request again).
    expect(mine.find((g) => g.id === "run-app")?.request).not.toHaveProperty("origin");
    expect(mine.find((g) => g.id === "run-site")?.origin).toBeUndefined();
    expect(mine.find((g) => g.id === "run-odd")?.origin).toBeUndefined();
    expect(gens.listGenerations({ account: ann.id, origin: "app" }).map((g) => g.id)).toEqual(["run-app"]);

    const list = async (query: string) => ((await (await routes.adminRunsList.GET(req(`/api/admin/generations?${query}`, { cookie: owner }))).json()) as { items: { id: string; origin?: unknown }[] }).items;
    expect((await list(`account=${ann.id}`)).map((x) => x.id).sort()).toEqual(["run-app", "run-odd", "run-site"]);
    const only = await list(`account=${ann.id}&origin=app`);
    expect(only.map((x) => x.id)).toEqual(["run-app"]);
    expect(only[0].origin).toEqual(origin);
    expect((await list("origin=app")).map((x) => x.id)).toEqual(["run-app"]);
    // A value it doesn't know filters nothing, as the list's other filters.
    expect(await list(`account=${ann.id}&origin=elsewhere`)).toHaveLength(3);
    // Facts only (a reader without the runs' content) still says where it came from.
    const facts = adminRuns.listAdminRuns({ account: ann.id, origin: "app" }, { content: false, emails: false }).items[0] as { origin?: unknown; prompt?: unknown };
    expect(facts.origin).toEqual(origin);
    expect(facts.prompt).toBeUndefined();
    // One run in full (GET /api/admin/generations/<id>) says it too.
    expect(runDetails("run-app")?.run.origin).toEqual(origin);
    expect(runDetails("run-site")?.run.origin).toBeUndefined();
  });
});

describe("a run a linked app asks for", () => {
  it("is stamped with the app by the server, whatever the request's body says; the account's own run has none", async () => {
    const who = auth.createAccount("runner@example.com", "long enough");
    // Its runs go to the ComfyUI on its own computer: they wait for its tab, and nothing is sent anywhere here.
    auth.setAccountGpu(who.id, { mode: "computer" });
    const cookie = auth.createSession(who.id).value;
    const linked = await link({ cookie }, { install_id: "install-run", app_version: "2.0.0" });
    const viewer = requests.appViewer(req("/api/v1/runs", { bearer: linked.tokens.access_token }));
    if (viewer instanceof Response) throw new Error("refused");
    const body = { feature: "image", modelId: "oss-z-image-turbo", prompt: "a lighthouse", gpuCheck: "skip" };
    const site = { host: "localhost:3000", origin: HOST, "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const stored = (id: string) => JSON.parse((db().prepare("SELECT request_json FROM generations WHERE id = ?").get(id) as { request_json: string }).request_json) as Record<string, unknown>;

    const asApp = await routes.generations.POST(requests.linkedRequest(viewer, `${HOST}/api/generations`, { method: "POST", headers: site, body: JSON.stringify({ ...body, origin: { kind: "app", grant: "forged", address: "https://evil.example" } }) }));
    expect(asApp.status).toBe(201);
    const made = (await asApp.json()) as { items: { id: string; origin?: unknown; request: Record<string, unknown> }[] };
    const origin = { kind: "app", grant: linked.tokens.grant_id, name: "Sketchpad", address: "http://localhost:3412", version: "2.0.0" };
    expect(stored(made.items[0].id).origin).toEqual(origin);
    expect(stored(made.items[0].id).account).toBe(who.id);
    expect(made.items[0].origin).toEqual(origin);
    expect(made.items[0].request).not.toHaveProperty("origin");

    const asSelf = await routes.generations.POST(req("/api/generations", { cookie, headers: { origin: HOST, "sec-fetch-site": "same-origin" }, body: { ...body, origin: { kind: "app", grant: "forged" } } }));
    expect(asSelf.status).toBe(201);
    const own = (await asSelf.json()) as { items: { id: string; origin?: unknown }[] };
    expect(stored(own.items[0].id).origin).toBeUndefined();
    expect(own.items[0].origin).toBeUndefined();
    expect(gens.listGenerations({ account: who.id, origin: "app" }).map((g) => g.id)).toEqual([made.items[0].id]);

    // The app is removed: its run still says where it was made from (the run has the app's name, address and version itself).
    expect((await routes.app.DELETE(req(`/api/account/apps/${linked.tokens.grant_id}`, { method: "DELETE", cookie }), ctx({ id: linked.tokens.grant_id }))).status).toBe(204);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id = ?").get(linked.tokens.grant_id)).toEqual({ n: 0 });
    expect(gens.getGeneration(made.items[0].id)?.origin).toEqual(origin);
    expect(gens.listGenerations({ account: who.id, origin: "app" }).map((g) => g.origin)).toEqual([origin]);
    expect(runDetails(made.items[0].id)?.run.origin).toEqual(origin);
  });
});

describe("coming back after signing in", () => {
  const back = (next: string) => `fuobe_link=${requests.returnCookieValue(next)}`;
  const allow = `/link/allow?${lib.linkRequestQuery((lib.readLinkRequest((k) => asked("v".repeat(43), { code_challenge: challengeOf("v".repeat(43)) })[k] ?? null) as { ok: true; request: import("@/lib/account-apps").LinkRequest }).request)}`;

  it("sends a signed-in account's next page back to the Allow page, once", () => {
    for (const path of ["/", "/welcome", "/settings", "/image?x=1"]) {
      const res = proxy(req(path, { cookie: ann.cookie, cookies: back(allow), headers: { accept: "text/html", "sec-fetch-dest": "document" } }));
      expect(res.status, path).toBe(303);
      expect(new URL(res.headers.get("location")!).pathname + new URL(res.headers.get("location")!).search).toBe(allow);
      expect(res.headers.get("set-cookie")).toContain("fuobe_link=; Max-Age=0");
    }
    const code = proxy(req("/welcome", { cookie: ann.cookie, cookies: back("/link/code"), headers: { accept: "text/html", "sec-fetch-dest": "document" } }));
    expect(new URL(code.headers.get("location")!).pathname).toBe("/link/code");
  });

  it("leaves everything else alone: a guest, the owner, the link pages, API calls, and a cookie this server didn't make", () => {
    const doc = { accept: "text/html", "sec-fetch-dest": "document" };
    expect(proxy(req("/welcome", { cookies: back(allow), headers: doc })).status).not.toBe(303);
    expect(proxy(req("/welcome", { cookie: owner, cookies: back(allow), headers: doc })).status).not.toBe(303);
    expect(passed(proxy(req(allow, { cookie: ann.cookie, cookies: back(allow), headers: doc })))).toBe(true);
    expect(passed(proxy(req("/link/code", { cookie: ann.cookie, cookies: back(allow), headers: doc })))).toBe(true);
    expect(proxy(req("/api/auth/me", { cookie: ann.cookie, cookies: back(allow) })).status).not.toBe(303);
    expect(proxy(req("/welcome", { cookie: ann.cookie, cookies: back(allow), method: "POST", headers: doc })).status).not.toBe(303);
    const forged = `fuobe_link=${Buffer.from(JSON.stringify({ next: "https://evil.example/", exp: Date.now() + 60_000 })).toString("base64url")}.${"A".repeat(43)}`;
    expect(proxy(req("/welcome", { cookie: ann.cookie, cookies: forged, headers: doc })).status).not.toBe(303);
    expect(proxy(req("/welcome", { cookie: ann.cookie, headers: doc })).status).not.toBe(303);
    // Never anywhere but this site's own link pages.
    expect(requests.returnCookieValue("https://evil.example/link/allow")).toBeNull();
    expect(requests.returnCookieValue("//evil.example/link/code")).toBeNull();
  });
});

describe("the pages and the open routes", () => {
  it("are open to a guest, so the visitor can sign in from there", () => {
    expect(passed(proxy(req("/link/allow?x=1")))).toBe(true);
    expect(passed(proxy(req("/link/code")))).toBe(true);
    for (const path of ["/api/v1/link/token", "/api/v1/link/device", "/link/allow/decide", "/link/code/check"]) expect(passed(proxy(req(path, { method: "POST" }))), path).toBe(true);
    expect(passed(proxy(req("/link/allow/check?page=code")))).toBe(true);
    // An app's server sends no Origin; a page of another site can't press Allow from a visitor's browser.
    const cross = proxy(req("/link/allow/decide", { method: "POST", cookie: ann.cookie, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }));
    expect(passed(cross)).toBe(false);
  });
});

describe("the pages' own routes", () => {
  it("take only so many calls a minute from one visitor, signed in or not", async () => {
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const from = { "x-forwarded-for": "203.0.113.40" };
      for (let i = 0; i < 120; i++) expect((await routes.check.GET(req("/link/allow/check?page=code", { headers: from }))).status).toBe(401);
      const held = await routes.check.GET(req("/link/allow/check?page=code", { headers: from }));
      expect(held.status).toBe(429);
      expect(held.headers.get("set-cookie")).toBeNull();
      expect((await routes.check.GET(req("/link/allow/check?page=code", { headers: { "x-forwarded-for": "203.0.113.41" } }))).status).toBe(401);
      for (let i = 0; i < 60; i++) expect((await routes.decide.POST(req("/link/allow/decide", { headers: from, body: {} }))).status).toBe(401);
      expect((await routes.decide.POST(req("/link/allow/decide", { headers: from, body: {} }))).status).toBe(429);
      for (let i = 0; i < 60; i++) expect((await routes.code.POST(req("/link/code/check", { headers: from, body: { code: "BCDF-GHJK" } }))).status).toBe(401);
      expect((await routes.code.POST(req("/link/code/check", { headers: from, body: { code: "BCDF-GHJK" } }))).status).toBe(429);
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  });
});

describe("with linked apps off", () => {
  it("answers 404 on every route and page, and a token made before is nobody", async () => {
    const { tokens } = await link(ann, { install_id: "install-off" });
    const v = verifier();
    for (const off of [() => delete process.env.FUOBE_ACCOUNT_APPS, () => (process.env.FUOBE_PUBLIC_SIGNUP = "0")]) {
      process.env.FUOBE_PUBLIC_SIGNUP = "1";
      process.env.FUOBE_ACCOUNT_APPS = "1";
      off();
      const answers = [
        await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: tokens.refresh_token } })),
        await routes.device.POST(req("/api/v1/link/device", { body: {} })),
        await routes.check.GET(req(allowUrl(asked(v)), { cookie: ann.cookie })),
        await routes.check.GET(req(allowUrl(asked(v)))),
        await routes.decide.POST(req("/link/allow/decide", { cookie: ann.cookie, body: { decision: "allow", token: "x", request: asked(v) } })),
        await routes.code.POST(req("/link/code/check", { cookie: ann.cookie, body: { code: "BCDF-GHJK" } })),
        await routes.apps.GET(req("/api/account/apps", { cookie: ann.cookie })),
        await routes.app.DELETE(req(`/api/account/apps/${tokens.grant_id}`, { method: "DELETE", cookie: ann.cookie }), ctx({ id: tokens.grant_id })),
        await routes.adminApps.GET(req(`/api/admin/accounts/${ann.id}/apps`, { cookie: owner }), ctx({ id: ann.id })),
        await routes.adminRevoke.POST(req(`/api/admin/accounts/${ann.id}/apps/${tokens.grant_id}/revoke`, { method: "POST", cookie: owner }), ctx({ id: ann.id, grant: tokens.grant_id })),
      ];
      expect(answers.map((r) => r.status)).toEqual(answers.map(() => 404));
      for (const r of answers) expect(r.headers.get("set-cookie")).toBeNull();
      const seen = requests.appViewer(req("/api/v1/runs", { bearer: tokens.access_token }));
      expect(seen instanceof Response && seen.status).toBe(404);
      expect(auth.requestViewer(req("/api/v1/runs", { bearer: tokens.access_token }))).toEqual({ kind: "guest" });
    }
    // The pages: not there (the owner's included), and a return cookie sends nobody anywhere.
    process.env.FUOBE_PUBLIC_SIGNUP = "1";
    delete process.env.FUOBE_ACCOUNT_APPS;
    for (const cookie of [undefined, ann.cookie, owner]) {
      for (const path of ["/link/allow?x=1", "/link/code"]) {
        const res = proxy(req(path, { cookie }));
        expect(passed(res), path).toBe(false);
        expect(res.status, path).toBe(404);
      }
    }
    const back = proxy(req("/welcome", { cookie: ann.cookie, cookies: `fuobe_link=${requests.returnCookieValue("/link/code")}`, headers: { accept: "text/html", "sec-fetch-dest": "document" } }));
    expect(back.status).not.toBe(303);
    // The token rule holds all the same: an app's token is never a way into the rest, and its own API isn't there.
    expect(proxy(req("/api/generations", { bearer: tokens.access_token })).status).toBe(403);
    expect(proxy(req("/api/v1/runs", { bearer: tokens.access_token })).status).toBe(404);
    // Nothing was removed: switched back on, the link is as it was.
    process.env.FUOBE_ACCOUNT_APPS = "1";
    expect(auth.requestViewer(req("/api/v1/runs", { bearer: tokens.access_token }))).toMatchObject({ kind: "account", account: { id: ann.id } });
  });
});

describe("an account's linked apps last as long as its sign-ins", () => {
  const patch = (id: string, body: unknown) => routes.adminAccount.PATCH(req(`/api/admin/accounts/${id}`, { method: "PATCH", cookie: owner, body }), ctx({ id }));
  const refresh = (token: string) => routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: token } }));
  /** Both of an app's tokens have stopped, and nothing of the link is left. */
  const ended = async (who: string, t: { access_token: string; refresh_token: string; grant_id: string }, why: string) => {
    const seen = requests.appViewer(req("/api/v1/runs", { bearer: t.access_token }));
    expect(seen instanceof Response && seen.status, why).toBe(401);
    expect(proxy(req("/api/v1/runs", { bearer: t.access_token })).status, why).toBe(401);
    expect((await refresh(t.refresh_token)).status, why).toBe(401);
    expect(apps.listGrants(who), why).toEqual([]);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE account_id = ?").get(who), why).toEqual({ n: 0 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(t.grant_id), why).toEqual({ n: 0 });
  };
  const person = (email: string) => {
    const a = auth.createAccount(email, "long enough");
    return { id: a.id, cookie: auth.createSession(a.id).value };
  };

  it("the owner signing an account out, giving it a new password or a new email ends its apps, and nobody else's", async () => {
    const other = await link(bea, { install_id: "install-bystander" });
    for (const [body, why] of [
      [{ signOut: true }, "signOut"],
      [{ password: "another long one" }, "password"],
      [{ email: "moved@example.com" }, "email"],
    ] as const) {
      const who = person(`${why.toLowerCase()}@example.com`);
      const t = (await link(who, { install_id: `install-${why}` })).tokens;
      // A code that waits for its trade, and a typed code it allowed, go too.
      const v = verifier();
      const q = asked(v, { install_id: `install-${why}-waiting` });
      const checked = (await (await routes.check.GET(req(allowUrl(q), { cookie: who.cookie }))).json()) as { token: string };
      const pressed = (await (await routes.decide.POST(req("/link/allow/decide", { cookie: who.cookie, body: { decision: "allow", token: checked.token, request: q } }))).json()) as { to: string };
      expect(requests.appViewer(req("/api/v1/runs", { bearer: t.access_token }))).not.toBeInstanceOf(Response);
      expect((await patch(who.id, body)).status, why).toBe(200);
      await ended(who.id, t, why);
      const late = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "authorization_code", code: new URL(pressed.to).searchParams.get("code"), code_verifier: v, redirect_uri: CALLBACK } }));
      expect(late.status, why).toBe(400);
      expect(apps.listGrants(who.id), why).toEqual([]);
      // Its sign-ins ended with them.
      expect(auth.requestViewer(req("/api/auth/me", { cookie: who.cookie })), why).toEqual({ kind: "guest" });
    }
    // Switching an account off and on again ends nothing: its apps stop while it is off, as its sign-ins do.
    const paused = person("paused@example.com");
    const p = (await link(paused, { install_id: "install-paused" })).tokens;
    expect((await patch(paused.id, { disabled: true })).status).toBe(200);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: p.access_token }))).toBeInstanceOf(Response);
    expect((await patch(paused.id, { disabled: false })).status).toBe(200);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: p.access_token }))).not.toBeInstanceOf(Response);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: other.tokens.access_token }))).not.toBeInstanceOf(Response);
  });

  it("an account's own new password ends its apps; its browser goes on with a new session", async () => {
    const who = person("own-password@example.com");
    const t = (await link(who, { install_id: "install-own-password" })).tokens;
    // The wrong current password changes nothing.
    const wrong = await routes.me.PATCH(req("/api/auth/me", { method: "PATCH", cookie: who.cookie, body: { current: "not the password", next: "a brand new one" } }));
    expect(wrong.status).toBe(403);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: t.access_token }))).not.toBeInstanceOf(Response);
    jar.set.mockClear();
    const res = await routes.me.PATCH(req("/api/auth/me", { method: "PATCH", cookie: who.cookie, body: { current: "long enough", next: "a brand new one" } }));
    expect(res.status).toBe(200);
    expect(jar.set).toHaveBeenCalledTimes(1);
    await ended(who.id, t, "own password");
    // Linked again from the app with the new sign-in: it works as before.
    const cookie = auth.createSession(who.id).value;
    const again = await link({ cookie }, { install_id: "install-own-password" });
    expect(again.res.status).toBe(200);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: again.tokens.access_token }))).not.toBeInstanceOf(Response);
  });

  it("a first password, and a provider's first sign-in to an account whose email was never confirmed, end them too", async () => {
    const made = auth.createOAuthAccount("provider@example.com", "google", "subject-1");
    const first = (await link({ cookie: auth.createSession(made.id).value }, { install_id: "install-first-password" })).tokens;
    await auth.setFirstAccountPassword(made.id, "its first password");
    await ended(made.id, first, "first password");

    const who = person("claimed@example.com");
    const t = (await link(who, { install_id: "install-claimed" })).tokens;
    auth.claimUnconfirmedAccount(auth.accountById(who.id)!, "github", "subject-2");
    await ended(who.id, t, "claimed");
  });

  it("the function the admin API calls does it in one write: no such account changes nothing", async () => {
    const who = person("one-write@example.com");
    const t = (await link(who, { install_id: "install-one-write" })).tokens;
    expect(() => auth.signOutAccount("nobody")).toThrow();
    expect(requests.appViewer(req("/api/v1/runs", { bearer: t.access_token }))).not.toBeInstanceOf(Response);
    auth.signOutAccount(who.id);
    await ended(who.id, t, "signOutAccount");
  });
});

describe("Sign everyone out", () => {
  it("ends every linked app of every account with their sign-ins, with or without the API tokens", async () => {
    const a = await link(ann, { install_id: "install-everyone-a" });
    const b = await link(bea, { install_id: "install-everyone-b" });
    const out = await routes.sessions.POST(req("/api/auth/sessions", { cookie: owner, body: {} }));
    expect(out.status).toBe(200);
    for (const t of [a, b]) {
      const res = requests.appViewer(req("/api/v1/runs", { bearer: t.tokens.access_token }));
      expect(res instanceof Response && res.status).toBe(401);
      expect((await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: t.tokens.refresh_token } }))).status).toBe(401);
    }
    for (const table of ["account_app_grants", "account_app_tokens", "account_app_codes", "account_app_devices"]) expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'account.app.revoke_all'").get()).toEqual({ n: 1 });

    // Everyone signs in again and links again; with the API tokens it is the same, and nothing is logged when no app was linked.
    owner = auth.createSession().value;
    ann.cookie = auth.createSession(ann.id).value;
    const again = await link(ann, { install_id: "install-everyone-a" });
    expect(again.res.status).toBe(200);
    expect((await routes.sessions.POST(req("/api/auth/sessions", { cookie: owner, body: { tokens: true } }))).status).toBe(200);
    expect(requests.appViewer(req("/api/v1/runs", { bearer: again.tokens.access_token }))).toBeInstanceOf(Response);
    expect(db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'account.app.revoke_all'").get()).toEqual({ n: 2 });
    owner = auth.createSession().value;
    expect((await routes.sessions.POST(req("/api/auth/sessions", { cookie: owner, body: {} }))).status).toBe(200);
    expect(db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'account.app.revoke_all'").get()).toEqual({ n: 2 });
  });

  it("a new studio password in Settings leaves linked apps as they are; with everyone signed out too, it ends them", async () => {
    ann.cookie = auth.createSession(ann.id).value;
    const a = await link(ann, { install_id: "install-new-studio-password" });
    expect(requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token }))).not.toBeInstanceOf(Response);
    expect(auth.setPassword("another install password")).toBe(0);
    expect(auth.sessionViewer(ann.cookie)).toMatchObject({ kind: "account" });
    expect(requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token }))).not.toBeInstanceOf(Response);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants").get()).toEqual({ n: 1 });
    expect(auth.setPassword("one more install password", { everyone: true })).toBe(1);
    expect(auth.sessionViewer(ann.cookie)).toBeNull();
    expect(requests.appViewer(req("/api/v1/runs", { bearer: a.tokens.access_token }))).toBeInstanceOf(Response);
    expect((await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: a.tokens.refresh_token } }))).status).toBe(401);
    expect(db().prepare("SELECT COUNT(*) AS n FROM account_app_grants").get()).toEqual({ n: 0 });
  });

  it("one server's 100 links all learn they ended: each refresh from its address is told to sign in again, none held", async () => {
    const L = requests.LINK_LIMITS;
    const LINKS = 100;
    // More than the address's misses: were an ended refresh one, the last of them would be held.
    expect(LINKS).toBeGreaterThan(L.tokenMisses);
    const at = { "x-forwarded-for": "203.0.113.70" };
    process.env.FUOBE_TRUST_PROXY = "1";
    try {
      const given: string[] = [];
      for (let n = 0; given.length < LINKS; n++) {
        const a = auth.createAccount(`server-link-${n}@example.com`, "long enough");
        const who = { cookie: auth.createSession(a.id).value };
        for (let i = 0; i < L.tradesPerAccount && given.length < LINKS; i++) {
          const v = verifier();
          const code = await allowedCode(who, v, { install_id: `install-server-${n}-${i}` });
          const res = await routes.token.POST(req("/api/v1/link/token", { headers: at, body: { grant_type: "authorization_code", code, code_verifier: v, redirect_uri: CALLBACK } }));
          expect(res.status, `link ${n}.${i}`).toBe(200);
          given.push(((await res.json()) as { refresh_token: string }).refresh_token);
        }
      }
      owner = auth.createSession().value;
      expect((await routes.sessions.POST(req("/api/auth/sessions", { cookie: owner, body: {} }))).status).toBe(200);
      for (const [i, token] of given.entries()) {
        const res = await routes.token.POST(req("/api/v1/link/token", { headers: at, body: { grant_type: "refresh_token", refresh_token: token } }));
        expect(res.status, `refresh ${i}`).toBe(401);
        expect(await res.json()).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
      }
      // None of them was a miss: the address still has its misses, and a code nobody gave is answered as one.
      const nobody = await routes.token.POST(req("/api/v1/link/token", { headers: at, body: { grant_type: "device_code", device_code: crypto.randomBytes(32).toString("base64url") } }));
      expect(nobody.status).toBe(400);
      expect(((await nobody.json()) as { code: string }).code).toBe("invalid_grant");
    } finally {
      delete process.env.FUOBE_TRUST_PROXY;
    }
  }, MANY_CALLS_MS);
});
