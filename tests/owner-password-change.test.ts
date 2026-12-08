import crypto from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { tempDir } from "./helpers/temp-dir";
// Route handlers call connection(); outside a request scope it would throw.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
const jar = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn(), get: vi.fn() }));
vi.mock("next/headers", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/headers")>()), cookies: async () => jar }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: () => {}, push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(),
}));

/*
 * Settings → Security: a new owner password. It ends every owner sign-in made before it, and the browser that changed it
 * goes on with a new session. Accounts stay signed in and the apps they linked stay linked; with "Also sign everyone
 * out" (the form's box while public sign-up is on, { everyone: true } in the request) every account signs in again and
 * every linked app ends, as Sign everyone out does.
 */

const dir = tempDir("fuobe-owner-password-");
process.env.FUOBE_DATA_DIR = dir;
process.env.COMFYUI_URL = "http://127.0.0.1:9";
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_ALLOWED_ORIGINS;
delete process.env.FUOBE_TRUST_PROXY;
process.env.FUOBE_PUBLIC_SIGNUP = "1";
process.env.FUOBE_ACCOUNT_APPS = "1";
const auth = await import("@/server/auth");
const { db } = await import("@/server/db");
const requests = await import("@/server/account-app-requests");
const { resetRates } = await import("@/server/rate");
const { proxy } = await import("@/proxy");
const { SecuritySettings } = await import("@/components/security-settings");
const routes = {
  password: await import("@/app/api/auth/password/route"),
  sessions: await import("@/app/api/auth/sessions/route"),
  token: await import("@/app/api/v1/link/token/route"),
  check: await import("@/app/link/allow/check/route"),
  decide: await import("@/app/link/allow/decide/route"),
};
afterAll(() => {
  delete process.env.FUOBE_PUBLIC_SIGNUP;
  delete process.env.FUOBE_ACCOUNT_APPS;
  delete process.env.FUOBE_PASSWORD;
});

const HOST = "http://localhost:3000";
const CALLBACK = "http://localhost:3412/api/link/callback";
const passed = (r: Response) => r.headers.get("x-middleware-next") === "1";

interface Init {
  method?: string;
  cookie?: string;
  bearer?: string;
  body?: unknown;
}
function req(url: string, o: Init = {}) {
  return new NextRequest(`${HOST}${url}`, {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
    headers: {
      host: "localhost:3000",
      ...(o.cookie && { cookie: `${auth.SESSION_COOKIE}=${o.cookie}` }),
      ...(o.bearer && { authorization: `Bearer ${o.bearer}` }),
      ...(o.body !== undefined && { "content-type": "application/json" }),
    },
    ...(o.body !== undefined && { body: JSON.stringify(o.body) }),
  });
}

interface Tokens {
  access_token: string;
  refresh_token: string;
}

/** An account links an app in its browser: the page's check, the Allow press, the app's trade. */
async function link(cookie: string, install: string): Promise<Tokens> {
  const v = crypto.randomBytes(32).toString("base64url");
  const q = {
    redirect_uri: CALLBACK,
    code_challenge: crypto.createHash("sha256").update(v).digest("base64url"),
    code_challenge_method: "S256",
    state: "state-1",
    app_name: "Fuobe",
    app_version: "0.1.0",
    install_id: install,
  };
  const checked = (await (await routes.check.GET(req(`/link/allow/check?${new URLSearchParams(q)}`, { cookie }))).json()) as { token: string };
  const pressed = (await (await routes.decide.POST(req("/link/allow/decide", { cookie, body: { decision: "allow", token: checked.token, request: q } }))).json()) as { to: string };
  const code = new URL(pressed.to).searchParams.get("code")!;
  const res = await routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "authorization_code", code, code_verifier: v, redirect_uri: CALLBACK } }));
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
}

const secret = () => (db().prepare("SELECT secret FROM auth_install WHERE id = 1").get() as { secret: string }).secret;
const grants = () => (db().prepare("SELECT COUNT(*) AS n FROM account_app_grants").get() as { n: number }).n;
const logged = () => (db().prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'account.app.revoke_all'").get() as { n: number }).n;
const appWorks = (t: Tokens) => !(requests.appViewer(req("/api/v1/runs", { bearer: t.access_token })) instanceof Response);
const refresh = (t: Tokens) => routes.token.POST(req("/api/v1/link/token", { body: { grant_type: "refresh_token", refresh_token: t.refresh_token } }));
const isAccount = (cookie: string, id: string) => {
  const v = auth.sessionViewer(cookie);
  return v?.kind === "account" && v.account.id === id;
};
/** A second owner sign-in: another browser's cookie, made at another moment. */
function otherBrowser(): string {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now - 60_000);
  const value = auth.createSession().value;
  vi.restoreAllMocks();
  return value;
}
/** The session the route gave the browser that sent the request. */
const given = () => jar.set.mock.calls.at(-1)?.[1] as string | undefined;
const change = (cookie: string | undefined, body: unknown, bearer?: string) => routes.password.POST(req("/api/auth/password", { cookie, bearer, body }));

let password = "install password";
let ann = { id: "", cookie: "" };
let bea = { id: "", cookie: "" };

beforeAll(() => {
  auth.setPassword(password);
  const a = auth.createAccount("ann@example.com", "long enough");
  const b = auth.createAccount("bea@example.com", "long enough");
  ann = { id: a.id, cookie: auth.createSession(a.id).value };
  bea = { id: b.id, cookie: auth.createSession(b.id).value };
});
beforeEach(() => {
  resetRates();
  jar.set.mockClear();
  jar.delete.mockClear();
  delete process.env.FUOBE_PASSWORD;
  process.env.FUOBE_PUBLIC_SIGNUP = "1";
  process.env.FUOBE_ACCOUNT_APPS = "1";
});

describe("a new owner password in Settings", () => {
  it("ends every owner sign-in made before it; accounts stay signed in and their apps stay linked", async () => {
    const mine = auth.createSession().value;
    const other = otherBrowser();
    expect(other).not.toBe(mine);
    const a = await link(ann.cookie, "install-default-a");
    const b = await link(bea.cookie, "install-default-b");
    const before = { secret: secret(), grants: grants(), logged: logged() };

    const res = await change(mine, { current: password, password: "a second password" });
    expect(res.status).toBe(200);
    password = "a second password";
    expect(auth.checkPassword(password)).toBe(true);
    expect(auth.checkPassword("install password")).toBe(false);

    // Every owner cookie from before is refused: this browser's old one and another browser's.
    expect(auth.validSession(mine)).toBe(false);
    expect(auth.validSession(other)).toBe(false);
    expect(passed(proxy(req("/api/settings", { cookie: other })))).toBe(false);
    // The browser that changed it goes on with a new session.
    expect(jar.set).toHaveBeenCalledTimes(1);
    expect(jar.set.mock.calls[0][0]).toBe(auth.SESSION_COOKIE);
    expect(jar.set.mock.calls[0][2]).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(given()).not.toBe(mine);
    expect(auth.validSession(given())).toBe(true);
    expect(jar.delete).not.toHaveBeenCalled();

    // Accounts: the same cookies, the same apps, the same tokens.
    expect(secret()).toBe(before.secret);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(isAccount(bea.cookie, bea.id)).toBe(true);
    expect(passed(proxy(req("/api/status", { cookie: ann.cookie })))).toBe(true);
    expect(appWorks(a)).toBe(true);
    expect(appWorks(b)).toBe(true);
    expect((await refresh(a)).status).toBe(200);
    expect(grants()).toBe(before.grants);
    expect(logged()).toBe(before.logged);
  });

  it("sent as { everyone: false } does the same", async () => {
    const mine = auth.createSession().value;
    const a = await link(ann.cookie, "install-false");
    const before = secret();
    expect((await change(mine, { current: password, password: "a third password", everyone: false })).status).toBe(200);
    password = "a third password";
    expect(auth.validSession(mine)).toBe(false);
    expect(secret()).toBe(before);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(appWorks(a)).toBe(true);
  });

  it("with Also sign everyone out, every account signs in again and every linked app ends", async () => {
    const mine = auth.createSession().value;
    const other = otherBrowser();
    const a = await link(ann.cookie, "install-everyone-a");
    const b = await link(bea.cookie, "install-everyone-b");
    const before = { secret: secret(), logged: logged() };
    const linked = grants();
    expect(linked).toBeGreaterThanOrEqual(2);

    const res = await change(mine, { current: password, password: "a fourth password", everyone: true });
    expect(res.status).toBe(200);
    password = "a fourth password";
    expect(auth.checkPassword(password)).toBe(true);

    expect(secret()).not.toBe(before.secret);
    expect(auth.validSession(mine)).toBe(false);
    expect(auth.validSession(other)).toBe(false);
    expect(auth.validSession(given())).toBe(true);
    expect(auth.sessionViewer(ann.cookie)).toBeNull();
    expect(auth.sessionViewer(bea.cookie)).toBeNull();
    for (const t of [a, b]) {
      expect(appWorks(t)).toBe(false);
      expect((await refresh(t)).status).toBe(401);
    }
    for (const table of ["account_app_grants", "account_app_tokens", "account_app_codes", "account_app_devices"]) expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    // The log row Sign everyone out writes, with how many apps ended.
    expect(logged()).toBe(before.logged + 1);
    const row = db().prepare("SELECT actor, detail_json FROM admin_audit WHERE action = 'account.app.revoke_all' ORDER BY id DESC LIMIT 1").get() as { actor: string; detail_json: string };
    expect(row.actor).toBe("owner");
    expect(JSON.parse(row.detail_json)).toEqual({ count: linked });
    // API tokens are not part of it.
    const { token, info } = auth.createToken("Script");
    const owner = auth.createSession().value;
    expect((await change(owner, { current: password, password: "a fifth password", everyone: true })).status).toBe(200);
    password = "a fifth password";
    expect(auth.validToken(`Bearer ${token}`)).toBe(true);
    // No app was linked: nothing is logged.
    expect(logged()).toBe(before.logged + 1);
    auth.revokeToken(info.id);
    // Everyone signs in again and links again.
    ann.cookie = auth.createSession(ann.id).value;
    bea.cookie = auth.createSession(bea.id).value;
    expect(appWorks(await link(ann.cookie, "install-everyone-a"))).toBe(true);
  });

  it("is the owner's signed-in browser's alone: a guest, an account and an API token are refused, and nothing changes", async () => {
    const a = await link(ann.cookie, "install-refused");
    const { token, info } = auth.createToken("Script");
    const before = { secret: secret(), grants: grants(), logged: logged() };
    for (const everyone of [undefined, true]) {
      const body = { current: password, password: "someone else's password", everyone };
      // The proxy stops a guest and an account before the route; the route itself takes the owner's session cookie only.
      const guest = proxy(req("/api/auth/password", { body }));
      expect(passed(guest)).toBe(false);
      expect([401, 403]).toContain(guest.status);
      const account = proxy(req("/api/auth/password", { cookie: ann.cookie, body }));
      expect(account.status).toBe(403);
      for (const res of [await change(undefined, body), await change(ann.cookie, body), await change(undefined, body, token)]) {
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe("Change the password from a signed-in browser");
      }
    }
    // The owner with the wrong current password, and a choice that is no yes or no.
    const owner = auth.createSession().value;
    expect((await change(owner, { current: "not the password", password: "someone else's password", everyone: true })).status).toBe(403);
    expect((await change(owner, { current: password, password: "someone else's password", everyone: "yes" })).status).toBe(400);
    expect(jar.set).not.toHaveBeenCalled();
    expect(auth.checkPassword(password)).toBe(true);
    expect(auth.validSession(owner)).toBe(true);
    expect(secret()).toBe(before.secret);
    expect(grants()).toBe(before.grants);
    expect(logged()).toBe(before.logged);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(appWorks(a)).toBe(true);
    auth.revokeToken(info.id);
  });
});

describe("the other ways the owner's password changes", () => {
  it("FUOBE_PASSWORD taking over ends the owner's sign-ins and no account's; Settings can't change it then", async () => {
    const owner = auth.createSession().value;
    const a = await link(ann.cookie, "install-env");
    const before = { secret: secret(), grants: grants() };
    process.env.FUOBE_PASSWORD = "from the server";
    expect(auth.validSession(owner)).toBe(false);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(appWorks(a)).toBe(true);
    const fromEnv = auth.createSession().value;
    expect(auth.validSession(fromEnv)).toBe(true);
    for (const everyone of [undefined, true]) {
      const res = await change(fromEnv, { current: "from the server", password: "a Settings password", everyone });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/FUOBE_PASSWORD/);
    }
    expect(secret()).toBe(before.secret);
    expect(grants()).toBe(before.grants);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(appWorks(a)).toBe(true);
  });

  it("removing the password, and a first one after it, leave accounts' sign-ins and apps as they are", async () => {
    const owner = auth.createSession().value;
    const a = await link(ann.cookie, "install-removed");
    const before = { secret: secret(), grants: grants() };
    const removed = await change(owner, { current: password, password: null });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ enabled: false });
    expect(jar.delete).toHaveBeenCalledWith(auth.SESSION_COOKIE);
    expect(auth.authEnabled()).toBe(false);
    expect(secret()).toBe(before.secret);
    expect(grants()).toBe(before.grants);
    // A first password: no session is asked for while there is none.
    jar.set.mockClear();
    const first = await change(undefined, { password: "a first password again" });
    expect(first.status).toBe(200);
    password = "a first password again";
    expect(auth.authEnabled()).toBe(true);
    expect(auth.validSession(given())).toBe(true);
    expect(auth.validSession(owner)).toBe(false);
    expect(secret()).toBe(before.secret);
    expect(isAccount(ann.cookie, ann.id)).toBe(true);
    expect(appWorks(a)).toBe(true);
  });

  it("removing it with Also sign everyone out ends accounts' sign-ins and apps too", async () => {
    const owner = auth.createSession().value;
    const a = await link(ann.cookie, "install-removed-everyone");
    const before = { secret: secret(), logged: logged() };
    expect((await change(owner, { current: password, password: null, everyone: true })).status).toBe(200);
    expect(secret()).not.toBe(before.secret);
    expect(secret()).not.toBe("");
    expect(grants()).toBe(0);
    expect(logged()).toBe(before.logged + 1);
    expect((await change(undefined, { password: "one more first password" })).status).toBe(200);
    password = "one more first password";
    expect(auth.sessionViewer(ann.cookie)).toBeNull();
    expect(appWorks(a)).toBe(false);
    ann.cookie = auth.createSession(ann.id).value;
  });

  it("Sign everyone out goes on ending every sign-in and every linked app, with the password as it is", async () => {
    const owner = auth.createSession().value;
    const a = await link(ann.cookie, "install-sign-everyone-out");
    const before = secret();
    expect((await routes.sessions.POST(req("/api/auth/sessions", { cookie: owner, body: {} }))).status).toBe(200);
    expect(secret()).not.toBe(before);
    expect(auth.validSession(owner)).toBe(false);
    expect(auth.sessionViewer(ann.cookie)).toBeNull();
    expect(appWorks(a)).toBe(false);
    expect(grants()).toBe(0);
    expect(auth.checkPassword(password)).toBe(true);
  });

  it("a first password on a new install makes the secret sessions are signed with", async () => {
    const fresh = tempDir("fuobe-owner-password-first-");
    process.env.FUOBE_DATA_DIR = fresh;
    vi.resetModules();
    try {
      const a = await import("@/server/auth");
      const d = (await import("@/server/db")).db;
      a.setPassword("a first password");
      const made = (d().prepare("SELECT secret FROM auth_install WHERE id = 1").get() as { secret: string }).secret;
      expect(made).toMatch(/^[0-9a-f]{64}$/);
      const s = a.createSession().value;
      expect(a.validSession(s)).toBe(true);
      a.setPassword("a second password");
      expect((d().prepare("SELECT secret FROM auth_install WHERE id = 1").get() as { secret: string }).secret).toBe(made);
      expect(a.validSession(s)).toBe(false);
    } finally {
      process.env.FUOBE_DATA_DIR = dir;
      vi.resetModules();
    }
  });
});

describe("Settings → Security: the password form's box", () => {
  const page = (status: { enabled: boolean; fromEnv: boolean }, active: boolean | null) => {
    const client = new QueryClient();
    client.setQueryData(["auth"], { ...status, tokens: [] });
    if (active !== null) client.setQueryData(["auth", "public"], { setting: active, fromEnv: null, active });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(SecuritySettings)));
  };
  const LABEL = "Also sign everyone out";
  const HELP = "Every account signs in again, and apps they linked are linked again.";

  it("shows with public sign-up on: off, labelled, with its help read after the label", () => {
    const html = page({ enabled: true, fromEnv: false }, true);
    expect(html).toContain("Change password");
    const box = /<button[^>]*role="checkbox"[^>]*>/.exec(html)?.[0] ?? "";
    expect(box).toContain('aria-checked="false"');
    const id = /\sid="([^"]+)"/.exec(box)?.[1] ?? "";
    const help = /aria-describedby="([^"]+)"/.exec(box)?.[1] ?? "";
    expect(id).not.toBe("");
    expect(help).not.toBe("");
    const label = new RegExp(`<label[^>]*for="${id}"[^>]*>([^<]*)</label>`).exec(html)?.[1];
    expect(label?.trim()).toBe(LABEL);
    expect(new RegExp(`<p[^>]*id="${help}"[^>]*>([^<]*)</p>`).exec(html)?.[1]?.trim()).toBe(HELP);
    // Between the password fields and the form's buttons.
    expect(html.indexOf("Repeat it")).toBeLessThan(html.indexOf(LABEL));
    expect(html.indexOf(LABEL)).toBeLessThan(html.indexOf("Change password"));
  });

  it("is absent with public sign-up off, before the page knows, with no password yet, and with the password set on the server", () => {
    const off = page({ enabled: true, fromEnv: false }, false);
    expect(off).toContain("Change password");
    for (const html of [off, page({ enabled: true, fromEnv: false }, null), page({ enabled: false, fromEnv: false }, false), page({ enabled: false, fromEnv: false }, null), page({ enabled: true, fromEnv: true }, true)]) {
      expect(html).not.toContain(LABEL);
      expect(html).not.toContain(HELP);
      expect(html).not.toContain('role="checkbox"');
    }
    expect(page({ enabled: false, fromEnv: false }, false)).toContain("Require a password");
    expect(page({ enabled: true, fromEnv: true }, true)).not.toContain("Change password");
  });
});
