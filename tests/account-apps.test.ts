import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/temp-dir";
import { authDb, dbBytes } from "./helpers/auth-db";

const dir = tempDir("fuobe-apps-");
process.env.FUOBE_DATA_DIR = dir;
delete process.env.FUOBE_PASSWORD;
delete process.env.FUOBE_PUBLIC_SIGNUP;
delete process.env.FUOBE_ACCOUNT_APPS;
delete process.env.FUOBE_ALLOWED_ORIGINS;
const auth = await import("@/server/auth");
const apps = await import("@/server/account-apps");
const lib = await import("@/lib/account-apps");
const requests = await import("@/server/account-app-requests");
const { db } = await import("@/server/db");
const { originOf, stamped, stampOf, withRunStamp, withoutStamp } = await import("@/server/run-stamp");

const verifier = () => crypto.randomBytes(32).toString("base64url");
const challengeOf = (v: string) => crypto.createHash("sha256").update(v).digest("base64url");
const CALLBACK = "http://localhost:3412/api/link/callback";

function linkRequest(v: string, over: Record<string, string> = {}) {
  const q: Record<string, string> = { redirect_uri: CALLBACK, code_challenge: challengeOf(v), code_challenge_method: "S256", state: "st-1", app_name: "Sketchpad", app_version: "0.1.0+abc", install_id: "inst-1", ...over };
  const r = lib.readLinkRequest((k) => q[k] ?? null);
  if (!r.ok) throw new Error(`bad request: ${r.why}`);
  return r.request;
}

const live = () => true;
let account = "";
let other = "";

beforeAll(() => {
  auth.setPassword("install password");
  account = auth.createAccount("apps@example.com", "long enough").id;
  other = auth.createAccount("other@example.com", "long enough").id;
});
afterEach(() => {
  delete process.env.FUOBE_PUBLIC_SIGNUP;
  delete process.env.FUOBE_ACCOUNT_APPS;
});

describe("which address may ask", () => {
  it("takes https anywhere, and http on this computer, a private network or a local name, any port", () => {
    for (const ok of [
      "https://studio.example.com/api/link/callback",
      "https://studio.example.com:8443/api/link/callback",
      "http://localhost/api/link/callback",
      "http://localhost:3000/api/link/callback",
      "http://127.0.0.1:3000/api/link/callback",
      "http://[::1]:3000/api/link/callback",
      "http://192.168.1.20:3000/api/link/callback",
      "http://10.0.0.5/api/link/callback",
      "http://172.16.4.4:8080/api/link/callback",
      "http://nas.local:3000/api/link/callback",
      "http://studio.lan/api/link/callback",
    ]) {
      const r = lib.checkRedirect(ok);
      expect(r.ok, ok).toBe(true);
      if (r.ok) expect(r.redirectUri).toBe(`${new URL(ok).origin}/api/link/callback`);
    }
  });

  it("refuses plain http on a public address: that app uses a typed code", () => {
    for (const no of ["http://studio.example.com/api/link/callback", "http://8.8.8.8:3000/api/link/callback", "http://172.32.0.1/api/link/callback", "http://localhost.evil.example/api/link/callback"]) {
      expect(lib.checkRedirect(no), no).toEqual({ ok: false, why: "plain-http" });
    }
  });

  it("refuses any other path, a query, a fragment, a sign-in part and other schemes", () => {
    for (const no of [
      "https://studio.example.com/",
      "https://studio.example.com/api/link/callback/",
      "https://studio.example.com/api/link/callback/..%2f",
      "https://studio.example.com/other",
      "https://studio.example.com/api/link/callback?x=1",
      "https://studio.example.com/api/link/callback?",
      "https://studio.example.com/api/link/callback#x",
    ]) {
      expect(lib.checkRedirect(no), no).toEqual({ ok: false, why: "path" });
    }
    for (const no of [
      "",
      null,
      "not an address",
      "/api/link/callback",
      "//evil.example/api/link/callback",
      "javascript:alert(1)",
      "ftp://studio.example.com/api/link/callback",
      "fuobe://app/api/link/callback",
      "https://user:pw@studio.example.com/api/link/callback",
      "https://good.example@evil.example/api/link/callback",
      "https://studio.example.com\\@evil.example/api/link/callback",
      "https://studio.example.com/api/link/callback" + "a".repeat(300),
    ]) {
      expect(lib.checkRedirect(no), String(no)).toEqual({ ok: false, why: "not-an-address" });
    }
  });

  it("reads every form of an address as the browser does, and takes plain http only where it leads to this computer or its network", () => {
    const P = "/api/link/callback";
    // Taken, and shown as the plain address the browser goes to.
    for (const [raw, address] of [
      ["http://2130706433", "http://127.0.0.1"],
      ["http://0x7f.1", "http://127.0.0.1"],
      ["http://017700000001", "http://127.0.0.1"],
      ["http://127.1:8080", "http://127.0.0.1:8080"],
      ["http://0.0.0.0:3000", "http://0.0.0.0:3000"],
      ["http://localhost.", "http://localhost."],
      ["http://app.localhost:3000", "http://app.localhost:3000"],
      ["http://evil.example.localhost", "http://evil.example.localhost"],
      ["http://intranet", "http://intranet"],
      ["http://100.64.0.1", "http://100.64.0.1"],
      ["http://100.127.255.254", "http://100.127.255.254"],
      ["http://169.254.10.10", "http://169.254.10.10"],
      ["http://[fd00::1]:3000", "http://[fd00::1]:3000"],
      ["http://[fe80::1]", "http://[fe80::1]"],
      ["http://[::ffff:10.0.0.1]", "http://[::ffff:a00:1]"],
      ["http://box.internal", "http://box.internal"],
      ["http://box.home.arpa", "http://box.home.arpa"],
      ["http://\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF48\uFF4F\uFF53\uFF54:3000", "http://localhost:3000"],
    ] as const) {
      const r = lib.checkRedirect(raw + P);
      expect(r, raw).toEqual({ ok: true, redirectUri: address + P, address });
    }
    // A public address in any form: that app uses a typed code.
    for (const raw of [
      "http://134744072",
      "http://0x08.0x08.0x08.0x08",
      "http://100.128.0.1",
      "http://100.63.255.255",
      "http://[2001:db8::1]",
      "http://[::ffff:8.8.8.8]",
      "http://evil.example.",
      "http://localhost.evil.example",
      "http://127.0.0.1.evil.example",
      "http://localhost\u3002evil.example",
    ]) {
      expect(lib.checkRedirect(raw + P), raw).toEqual({ ok: false, why: "plain-http" });
    }
    // Not an address: a sign-in part, a name with an empty part, a dot written as %2e.
    for (const raw of [
      "http://localhost@evil.example",
      "http://localhost:3000@evil.example",
      "https://studio.example.com:pw@evil.example",
      "http://.",
      "http://..",
      "http://a..b",
      "https://a..b",
      "https://.example.com",
      "http://127.0.0.1%2eevil.example",
      "http://localhost:99999",
    ]) {
      expect(lib.checkRedirect(raw + P).ok, raw).toBe(false);
    }
    for (const raw of ["http://.", "http://..", "http://a..b", "https://a..b", "https://.example.com", "http://localhost@evil.example"]) {
      expect(lib.checkRedirect(raw + P), raw).toEqual({ ok: false, why: "not-an-address" });
    }
  });

  it("shows the address exactly as the browser will go to it", () => {
    const r = lib.checkRedirect("HTTPS://Studio.Example.COM:443/api/link/callback");
    expect(r).toEqual({ ok: true, redirectUri: "https://studio.example.com/api/link/callback", address: "https://studio.example.com" });
    const idn = lib.checkRedirect("https://fuobé.example/api/link/callback");
    expect(idn.ok && idn.address).toBe("https://xn--fuob-epa.example");
  });
});

describe("a link request", () => {
  it("needs an S256 challenge and a state", () => {
    const v = verifier();
    const base: Record<string, string> = { redirect_uri: CALLBACK, code_challenge: challengeOf(v), code_challenge_method: "S256", state: "abc" };
    const read = (q: Record<string, string>) => lib.readLinkRequest((k) => q[k] ?? null);
    expect(read(base).ok).toBe(true);
    expect(read({ ...base, code_challenge_method: "plain" })).toEqual({ ok: false, why: "request" });
    expect(read({ ...base, code_challenge: "short" })).toEqual({ ok: false, why: "request" });
    expect(read({ ...base, state: "" })).toEqual({ ok: false, why: "request" });
    expect(read({ ...base, state: "has space" })).toEqual({ ok: false, why: "request" });
    expect(read({ ...base, state: "x".repeat(300) })).toEqual({ ok: false, why: "request" });
    expect(read({ ...base, redirect_uri: "http://example.com/api/link/callback" })).toEqual({ ok: false, why: "plain-http" });
  });

  it("takes a plain app name and keeps none for anything else, or for a name that reads like this site's own or its people's", () => {
    expect(lib.cleanAppName("My Studio (home)")).toBe("My Studio (home)");
    expect(lib.cleanAppName("  Sketch   Desk ")).toBe("Sketch Desk");
    for (const odd of ["", null, "<b>x</b>", "https://bank.example", "a".repeat(60), "Sketch\u202Ecod", "x@y", "\u2713 Official"]) expect(lib.cleanAppName(odd), String(odd)).toBe(lib.DEFAULT_APP_NAME);
    // This site's own name, its address and its people, in any case or spacing, with accents, digits or letters of
    // other alphabets that look the same, and any web address.
    const site = [
      "Fuobe", "FUOBE", "fuobe.com", "Fuobe Support", "Fuobe Desktop", "F u o b e", "Fu-o-be", "fu0be", "FU0B3", "fuobé", "Fuoobe",
      "f\u03C5obe", "Fu\u043Ebe", "\uFF26\uFF55\uFF4F\uFF42\uFF45", "Support", "Supp0rt", "Customer Support", "Admin", "Adm1n", "Adrnin",
      "Admin Team", "Official", "0fficial App", "Staff", "Security Check", "Moderator", "Help Desk", "Verify", "Verification",
      "evil.example", "My App.io", "fuo.be",
    ];
    for (const name of site) {
      expect(lib.looksLikeSite(name), name).toBe(true);
      expect(lib.cleanAppName(name), name).toBe(lib.DEFAULT_APP_NAME);
    }
    for (const name of ["Sketchpad", "Photo Booth", "Comfy Bridge", "App 2.1", "Mr. Bean", "Studio (beta)", "Lightroom", "Blogging Tool"]) {
      expect(lib.looksLikeSite(name), name).toBe(false);
      expect(lib.cleanAppName(name), name).toBe(name);
    }
    // The name of an app that gives none is never this site's own.
    expect(lib.looksLikeSite(lib.DEFAULT_APP_NAME)).toBe(false);
    expect(lib.cleanToken("0.1.0+abc123", 40)).toBe("0.1.0+abc123");
    expect(lib.cleanToken("has space", 40)).toBeNull();
    expect(lib.cleanToken("x".repeat(41), 40)).toBeNull();
  });

  it("names an app by where it runs and the name it gives itself, never by this site's name, and says when a code was asked for", () => {
    expect(lib.whereLine("http://localhost:3412")).toBe("It runs on this computer.");
    expect(lib.whereLine("http://[::1]:3000")).toBe("It runs on this computer.");
    for (const a of ["http://192.168.1.20:3000", "http://10.0.0.5", "http://studio.local:3000", "http://studio:3000"]) expect(lib.whereLine(a), a).toBe("It runs on your own network.");
    for (const a of ["https://evil.example", "https://203.0.113.9"]) {
      expect(lib.whereLine(a), a).toBe("It is a website of its own, apart from Fuobe.");
      expect(lib.notNowGoesBack(a), a).toBe(false);
    }
    for (const a of ["http://localhost:3412", "http://192.168.1.20:3000", "http://studio.local:3000", "http://169.254.1.1"]) expect(lib.notNowGoesBack(a), a).toBe(true);
    expect(lib.nameLine("Render box")).toBe("It calls itself “Render box”.");
    expect(lib.nameLine(lib.DEFAULT_APP_NAME)).toBeUndefined();
    // Only an app at this studio's own domain, over https, is called one of its own.
    const own: [string, string][] = [
      ["https://comfy.example.com", "example.com"],
      ["https://comfy.example.com", "www.example.com"],
      ["https://example.com", "example.com"],
      ["https://a.b.example.com:8443", "example.com"],
      ["https://Comfy.Example.com", "EXAMPLE.com."],
    ];
    for (const [a, site] of own) expect(lib.isOwnApp(a, site), `${a} on ${site}`).toBe(true);
    const other: [string, string][] = [
      ["https://evilexample.com", "example.com"],
      ["https://example.com.evil.example", "example.com"],
      ["http://comfy.example.com", "example.com"],
      ["https://comfy.example.com", "studio.example.com"],
      ["https://comfy.example.com", "localhost"],
      ["https://studio.local", "studio.local"],
      ["https://203.0.113.9", "203.0.113.9"],
      ["https://x.example.com", ""],
      ["not an address", "example.com"],
    ];
    for (const [a, site] of other) expect(lib.isOwnApp(a, site), `${a} on ${site}`).toBe(false);
    expect(lib.ownAppLine("https://comfy.example.com")).toBe("A Fuobe app · comfy.example.com");
    expect(lib.askedLine(0)).toBe("The app asked for this code just now.");
    expect(lib.askedLine(59, "DE")).toBe("The app asked for this code just now, from Germany.");
    expect(lib.askedLine(61)).toBe("The app asked for this code a minute ago.");
    expect(lib.askedLine(9 * 60 + 5, "JP")).toBe("The app asked for this code 9 minutes ago, from Japan.");
    expect(lib.askedLine(30, "ZZ")).toBe("The app asked for this code just now.");
    for (const words of [lib.LINK_CAUTION, lib.CODE_CAUTION]) {
      expect(words).toMatch(/^Only (allow an app|type a code from an app) you started yourself, just now/);
      expect(words).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("goes back to the app with the code or the refusal, and the app's state", () => {
    const r = linkRequest(verifier(), { state: "s/1+2" });
    const ok = new URL(lib.answerUrl(r, { code: "CODE" }));
    expect(ok.origin + ok.pathname).toBe(CALLBACK);
    expect(ok.searchParams.get("code")).toBe("CODE");
    expect(ok.searchParams.get("state")).toBe("s/1+2");
    const no = new URL(lib.answerUrl(r, { error: "access_denied" }));
    expect(no.searchParams.get("error")).toBe("access_denied");
    expect(no.searchParams.has("code")).toBe(false);
  });

  it("is a page a sign-in may come back to, with every value as it was, and nothing else is", () => {
    const r = linkRequest(verifier());
    const path = `/link/allow?${lib.linkRequestQuery(r)}`;
    expect(lib.linkReturnPath(path)).toBe(path);
    const back = lib.readLinkRequest((k) => new URL(path, "http://x").searchParams.get(k));
    expect(back).toEqual({ ok: true, request: r });
    expect(lib.linkReturnPath("/link/code")).toBe("/link/code");
    expect(lib.linkReturnPath("/link/code?code=BCDF-GHJK")).toBe("/link/code");
    for (const no of ["/", "/settings", "/link/allow", "/link/allow?redirect_uri=http://evil.example/api/link/callback", "https://evil.example/link/code", "//evil.example/link/code", "/link/other", null, ""]) {
      expect(lib.linkReturnPath(no), String(no)).toBeNull();
    }
  });
});

describe("PKCE", () => {
  it("takes only the verifier whose SHA-256 is the challenge", () => {
    const v = verifier();
    expect(apps.pkceMatches(v, challengeOf(v))).toBe(true);
    expect(apps.pkceMatches(verifier(), challengeOf(v))).toBe(false);
    expect(apps.pkceMatches("", challengeOf(v))).toBe(false);
    expect(apps.pkceMatches(null, challengeOf(v))).toBe(false);
    expect(apps.pkceMatches("short", challengeOf(v))).toBe(false);
    // The challenge is never taken as its own verifier (no "plain" method).
    expect(apps.pkceMatches(challengeOf(v), challengeOf(v))).toBe(false);
    expect(apps.pkceMatches(v, "not a challenge")).toBe(false);
  });
});

describe("the code an Allow answers with", () => {
  it("is traded once for tokens, with the verifier and the same address", () => {
    const v = verifier();
    const r = linkRequest(v);
    const code = apps.issueCode(account, r)!;
    expect(code).toMatch(/^[\w-]{43}$/);
    const done = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.tokens.accessToken).toMatch(/^fuobe_app_[\w-]{43}$/);
    expect(done.tokens.refreshToken).toMatch(/^fuobe_apr_[\w-]{43}$/);
    expect(done.tokens.expiresIn).toBe(3600);
    expect(done.tokens.grant).toMatchObject({ accountId: account, appName: "Sketchpad", appAddress: "http://localhost:3412", appVersion: "0.1.0+abc", installId: "inst-1", scopes: ["runs", "library", "feedback"] });
    expect(apps.grantOfAccessToken(done.tokens.accessToken)?.id).toBe(done.tokens.grant.id);
  });

  it("never stores a code or a token as it is", () => {
    const v = verifier();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "inst-bytes" }))!;
    const done = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live);
    if (!done.ok) throw new Error("no tokens");
    const bytes = dbBytes(dir);
    for (const secret of [code, done.tokens.accessToken, done.tokens.refreshToken, done.tokens.accessToken.slice(10), done.tokens.refreshToken.slice(10)]) expect(bytes).not.toContain(secret);
    const rows = authDb().prepare("SELECT hash FROM account_app_tokens WHERE grant_id = ?").all(done.tokens.grant.id) as { hash: string }[];
    expect(rows.map((x) => x.hash).sort()).toEqual([done.tokens.accessToken, done.tokens.refreshToken].map((t) => crypto.createHash("sha256").update(t).digest("hex")).sort());
  });

  it("is refused with another verifier, another address or after its minute, and still works for its app", () => {
    const v = verifier();
    const t0 = Date.now();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "inst-2" }), t0)!;
    expect(apps.tradeCode({ code, verifier: verifier(), redirectUri: CALLBACK }, live, t0)).toEqual({ ok: false, why: "verifier" });
    expect(apps.tradeCode({ code, verifier: undefined, redirectUri: CALLBACK }, live, t0)).toEqual({ ok: false, why: "verifier" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: "http://localhost:9999/api/link/callback" }, live, t0)).toEqual({ ok: false, why: "redirect" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: undefined }, live, t0)).toEqual({ ok: false, why: "redirect" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, () => false, t0)).toEqual({ ok: false, why: "account" });
    expect(apps.tradeCode({ code: "nope", verifier: v, redirectUri: CALLBACK }, live, t0)).toEqual({ ok: false, why: "invalid" });
    expect(apps.tradeCode({ code: crypto.randomBytes(32).toString("base64url"), verifier: v, redirectUri: CALLBACK }, live, t0)).toEqual({ ok: false, why: "invalid" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live, t0 + 60_001)).toEqual({ ok: false, why: "expired" });
    // A wrong trade changed nothing: the right verifier and address still link.
    expect(apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live, t0 + 59_000).ok).toBe(true);
  });

  it("sent again without its verifier or its address is refused and changes nothing", () => {
    const v = verifier();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "inst-replay" }))!;
    const first = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live);
    if (!first.ok) throw new Error("no tokens");
    // Whoever holds only the code (a log line, a page's history) can't end the link with it.
    expect(apps.tradeCode({ code, verifier: null, redirectUri: null }, live)).toEqual({ ok: false, why: "redirect" });
    expect(apps.tradeCode({ code, verifier: undefined, redirectUri: CALLBACK }, live)).toEqual({ ok: false, why: "verifier" });
    expect(apps.tradeCode({ code, verifier: verifier(), redirectUri: CALLBACK }, live)).toEqual({ ok: false, why: "verifier" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: "http://localhost:9999/api/link/callback" }, live)).toEqual({ ok: false, why: "redirect" });
    expect(apps.grantOfAccessToken(first.tokens.accessToken)?.id).toBe(first.tokens.grant.id);
    expect(apps.listGrants(account).some((g) => g.id === first.tokens.grant.id)).toBe(true);
    expect(apps.refreshTokens(first.tokens.refreshToken, live).ok).toBe(true);
  });

  it("sent a second time with its verifier gives nothing and ends the grant its first trade made", () => {
    const v = verifier();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "inst-3" }))!;
    const first = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live);
    if (!first.ok) throw new Error("no tokens");
    expect(apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live)).toEqual({ ok: false, why: "used" });
    expect(apps.grantOfAccessToken(first.tokens.accessToken)).toBeNull();
    expect(apps.refreshTokens(first.tokens.refreshToken, live)).toMatchObject({ ok: false });
    expect(apps.listGrants(account).some((g) => g.id === first.tokens.grant.id)).toBe(false);
  });

  it("checks a trade before anything changes, reading only: a code nobody gave, a wrong one, or the account a right one counts for", () => {
    const v = verifier();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "inst-check" }))!;
    const spy = vi.spyOn(db(), "transaction");
    try {
      expect(apps.tradeCheck({ code, verifier: v, redirectUri: CALLBACK })).toEqual({ accountId: account });
      expect(apps.tradeCheck({ code, verifier: verifier(), redirectUri: CALLBACK })).toBe("wrong");
      expect(apps.tradeCheck({ code, verifier: null, redirectUri: null })).toBe("wrong");
      expect(apps.tradeCheck({ code, verifier: v, redirectUri: "http://localhost:9999/api/link/callback" })).toBe("wrong");
      expect(apps.tradeCheck({ code: crypto.randomBytes(32).toString("base64url"), verifier: v, redirectUri: CALLBACK })).toBe("unknown");
      for (const odd of ["nope", "", null, undefined]) expect(apps.tradeCheck({ code: odd, verifier: v, redirectUri: CALLBACK })).toBe("unknown");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    // The wrong checks and a wrong trade changed nothing: the code still links.
    expect(apps.tradeCode({ code, verifier: verifier(), redirectUri: CALLBACK }, live)).toEqual({ ok: false, why: "verifier" });
    expect(apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live).ok).toBe(true);
  });

  it("is held to a few waiting at once for one account", () => {
    const t0 = Date.now() + 3_600_000;
    const made = Array.from({ length: 25 }, (_, i) => apps.issueCode(other, linkRequest(verifier(), { install_id: `many-${i}` }), t0));
    expect(made.filter(Boolean)).toHaveLength(20);
    // A minute on, they have run out and new ones fit.
    expect(apps.issueCode(other, linkRequest(verifier()), t0 + 61_000)).toBeTruthy();
  });
});

function linked(install: string, who = account, now = Date.now()) {
  const v = verifier();
  const code = apps.issueCode(who, linkRequest(v, { install_id: install }), now)!;
  const done = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live, now);
  if (!done.ok) throw new Error(`no tokens: ${done.why}`);
  return done.tokens;
}

describe("refresh", () => {
  it("gives a new pair and ends the old refresh token; the old access token lasts its hour", () => {
    const t = linked("refresh-1");
    const next = apps.refreshTokens(t.refreshToken, live);
    if (!next.ok) throw new Error("no refresh");
    expect(next.tokens.accessToken).not.toBe(t.accessToken);
    expect(next.tokens.refreshToken).not.toBe(t.refreshToken);
    expect(next.tokens.grant.id).toBe(t.grant.id);
    expect(apps.grantOfAccessToken(next.tokens.accessToken)?.id).toBe(t.grant.id);
    expect(apps.grantOfAccessToken(t.accessToken)?.id).toBe(t.grant.id);
    expect(apps.grantOfAccessToken(t.accessToken, Date.now() + 3_600_001)).toBeNull();
  });

  it("a refresh token used twice ends the whole grant, the newer tokens too", () => {
    const t = linked("refresh-2");
    const next = apps.refreshTokens(t.refreshToken, live);
    if (!next.ok) throw new Error("no refresh");
    // The new pair was used: its answer reached the app, so the old refresh token sent again is someone else's copy.
    expect(apps.grantOfAccessToken(next.tokens.accessToken)?.id).toBe(t.grant.id);
    expect(apps.refreshTokens(t.refreshToken, live)).toEqual({ ok: false, why: "reused", grantId: t.grant.id });
    expect(apps.grantOfAccessToken(next.tokens.accessToken)).toBeNull();
    expect(apps.grantOfAccessToken(t.accessToken)).toBeNull();
    expect(apps.refreshTokens(next.tokens.refreshToken, live)).toEqual({ ok: false, why: "invalid" });
    // The grant is gone, with every token it had.
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id = ?").get(t.grant.id)).toEqual({ n: 0 });
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(t.grant.id)).toEqual({ n: 0 });
  });

  describe("a renewal whose answer was lost", () => {
    const grantLeft = (id: string) => (authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id = ?").get(id) as { n: number }).n === 1;
    const renew = (token: string, now?: number) => {
      const r = apps.refreshTokens(token, live, now);
      if (!r.ok) throw new Error(`no refresh: ${r.why}`);
      return r.tokens;
    };

    it("the same refresh token sent again soon, before anything the first answer gave was used, gives a new pair", () => {
      const t = linked("lost-1");
      const lost = renew(t.refreshToken);
      const got = renew(t.refreshToken);
      expect(got.grant.id).toBe(t.grant.id);
      expect(got.accessToken).not.toBe(lost.accessToken);
      expect(got.refreshToken).not.toBe(lost.refreshToken);
      // The pair the app never got works no more; the one it got does, and goes on as any pair does.
      expect(apps.grantOfAccessToken(lost.accessToken)).toBeNull();
      expect(apps.grantOfAccessToken(got.accessToken)?.id).toBe(t.grant.id);
      expect(grantLeft(t.grant.id)).toBe(true);
      expect(renew(got.refreshToken).grant.id).toBe(t.grant.id);
    });

    it("an answer lost twice still leaves the app linked", () => {
      const t = linked("lost-2");
      renew(t.refreshToken);
      renew(t.refreshToken);
      const got = renew(t.refreshToken);
      expect(apps.grantOfAccessToken(got.accessToken)?.id).toBe(t.grant.id);
      // Only the last pair is live: the lost answers' access tokens are gone (the first one, from the link, lasts its
      // hour), and one refresh token wasn't used.
      expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ? AND kind = 'access'").get(t.grant.id)).toEqual({ n: 2 });
      expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ? AND kind = 'refresh' AND used_at IS NULL").get(t.grant.id)).toEqual({ n: 1 });
    });

    it("once the first answer's pair was used, or past the few minutes, the old token sent again ends the link", () => {
      const a = linked("lost-used-access");
      apps.grantOfAccessToken(renew(a.refreshToken).accessToken);
      expect(apps.refreshTokens(a.refreshToken, live)).toEqual({ ok: false, why: "reused", grantId: a.grant.id });
      expect(grantLeft(a.grant.id)).toBe(false);

      const b = linked("lost-used-refresh");
      renew(renew(b.refreshToken).refreshToken);
      expect(apps.refreshTokens(b.refreshToken, live)).toEqual({ ok: false, why: "reused", grantId: b.grant.id });
      expect(grantLeft(b.grant.id)).toBe(false);

      const t0 = Date.now();
      const c = linked("lost-late", account, t0);
      renew(c.refreshToken, t0);
      expect(apps.refreshTokens(c.refreshToken, live, t0 + apps.REFRESH_RETRY_MS + 1)).toEqual({ ok: false, why: "reused", grantId: c.grant.id });
      expect(grantLeft(c.grant.id)).toBe(false);
    });

    it("once the link was used after the first renewal, with any of its tokens, the old token sent again ends the link", () => {
      // The access token from before the renewal, used before it and again after it.
      const t0 = Date.now();
      const a = linked("lost-then-used-old", account, t0);
      expect(apps.grantOfAccessToken(a.accessToken, t0)?.id).toBe(a.grant.id);
      renew(a.refreshToken, t0 + 1_000);
      expect(apps.grantOfAccessToken(a.accessToken, t0 + 2_000)?.id).toBe(a.grant.id);
      expect(apps.refreshTokens(a.refreshToken, live, t0 + 3_000)).toEqual({ ok: false, why: "reused", grantId: a.grant.id });
      expect(grantLeft(a.grant.id)).toBe(false);

      // The same token, first used only after the renewal.
      const b = linked("lost-then-first-use", account, t0);
      renew(b.refreshToken, t0 + 1_000);
      expect(apps.grantOfAccessToken(b.accessToken, t0 + 2_000)?.id).toBe(b.grant.id);
      expect(apps.refreshTokens(b.refreshToken, live, t0 + 3_000)).toEqual({ ok: false, why: "reused", grantId: b.grant.id });
      expect(grantLeft(b.grant.id)).toBe(false);

      // Used only before the renewal: the second try still works, and again after it.
      const c = linked("lost-used-before", account, t0);
      expect(apps.grantOfAccessToken(c.accessToken, t0)?.id).toBe(c.grant.id);
      renew(c.refreshToken, t0 + 1_000);
      renew(c.refreshToken, t0 + 2_000);
      expect(renew(c.refreshToken, t0 + 3_000).grant.id).toBe(c.grant.id);
      expect(grantLeft(c.grant.id)).toBe(true);
    });

    it("the pair a second try took the place of, sent later, ends the link: a refresh token that went two ways", () => {
      const t = linked("lost-two-ways");
      const first = renew(t.refreshToken);
      const second = renew(t.refreshToken);
      expect(apps.refreshTokens(first.refreshToken, live)).toEqual({ ok: false, why: "reused", grantId: t.grant.id });
      expect(apps.grantOfAccessToken(second.accessToken)).toBeNull();
      expect(grantLeft(t.grant.id)).toBe(false);
    });

    it("an account switched off meanwhile gets nothing, and its link is left as it is", () => {
      const t = linked("lost-off");
      const lost = renew(t.refreshToken);
      expect(apps.refreshTokens(t.refreshToken, () => false)).toEqual({ ok: false, why: "account" });
      expect(grantLeft(t.grant.id)).toBe(true);
      expect(apps.grantOfAccessToken(lost.accessToken)?.id).toBe(t.grant.id);
    });
  });

  it("refuses an access token, an unknown token and one past its time", () => {
    const t0 = Date.now();
    const t = linked("refresh-3", account, t0);
    expect(apps.refreshTokens(t.accessToken, live)).toEqual({ ok: false, why: "invalid" });
    expect(apps.refreshTokens(`fuobe_apr_${crypto.randomBytes(32).toString("base64url")}`, live)).toEqual({ ok: false, why: "invalid" });
    expect(apps.refreshTokens("", live)).toEqual({ ok: false, why: "invalid" });
    // Past its time it is refused while its row is still there, and once the row has been cleared away.
    const late = t0 + 90 * 86_400_000 + 1;
    const swept = globalThis as { __fuobeAppsSwept?: number };
    const before = swept.__fuobeAppsSwept;
    swept.__fuobeAppsSwept = late;
    expect(apps.refreshTokens(t.refreshToken, live, late)).toEqual({ ok: false, why: "expired" });
    swept.__fuobeAppsSwept = 0;
    expect(apps.refreshTokens(t.refreshToken, live, late)).toEqual({ ok: false, why: "invalid" });
    swept.__fuobeAppsSwept = before;
  });

  it("gives a switched-off account nothing, and its refresh token works again once it is back on", () => {
    const t = linked("refresh-4");
    expect(apps.refreshTokens(t.refreshToken, () => false)).toEqual({ ok: false, why: "account" });
    expect(apps.refreshTokens(t.refreshToken, live).ok).toBe(true);
  });
});

describe("grants", () => {
  it("removing one deletes it with its tokens at once, and only its own account can", () => {
    const t = linked("grant-1");
    expect(apps.revokeGrant(other, t.grant.id)).toBeNull();
    expect(apps.grantOfAccessToken(t.accessToken)?.id).toBe(t.grant.id);
    expect(apps.revokeGrant(account, t.grant.id)).toMatchObject({ id: t.grant.id, installId: "grant-1" });
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id = ?").get(t.grant.id)).toEqual({ n: 0 });
    expect(apps.grantOfAccessToken(t.accessToken)).toBeNull();
    expect(apps.refreshTokens(t.refreshToken, live)).toEqual({ ok: false, why: "invalid" });
    expect(apps.revokeGrant(account, t.grant.id)).toBeNull();
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(t.grant.id)).toEqual({ n: 0 });
  });

  it("the same install linked again takes the earlier one's place; another install is its own", () => {
    const a = linked("same-install");
    const b = linked("other-install");
    const again = linked("same-install");
    expect(apps.grantOfAccessToken(a.accessToken)).toBeNull();
    expect(apps.grantOfAccessToken(b.accessToken)?.id).toBe(b.grant.id);
    expect(apps.grantOfAccessToken(again.accessToken)?.id).toBe(again.grant.id);
    // Another account's link of the same install is its own.
    const theirs = linked("same-install", other);
    expect(apps.grantOfAccessToken(again.accessToken)?.id).toBe(again.grant.id);
    expect(apps.grantOfAccessToken(theirs.accessToken)?.accountId).toBe(other);
  });

  it("an account has at most 50: past it, the ones used longest ago end", () => {
    const who = auth.createAccount("many@example.com", "long enough").id;
    const t0 = Date.now();
    const first = linked("cap-0", who, t0);
    for (let i = 1; i <= 50; i++) linked(`cap-${i}`, who, t0 + i);
    expect(apps.listGrants(who)).toHaveLength(50);
    expect(apps.grantOfAccessToken(first.accessToken)).toBeNull();
  });

  it("notes a grant's use, and the version and install id its app sent", () => {
    const t = linked("seen-1");
    const now = Date.now() + 60_000;
    const seen = apps.noteGrantSeen(t.grant, { appVersion: "0.2.0", installId: "seen-1b" }, now);
    expect(seen).toMatchObject({ appVersion: "0.2.0", installId: "seen-1b", lastUsedAt: now });
    expect(apps.listGrants(account).find((g) => g.id === t.grant.id)).toMatchObject({ appVersion: "0.2.0", installId: "seen-1b", lastUsedAt: now });
    // Nothing new a moment later: nothing is written.
    expect(apps.noteGrantSeen(seen, { appVersion: "0.2.0" }, now + 1000).lastUsedAt).toBe(now);
  });

  it("a grant with no token left that works is gone: from the list at once, and its row at the next clean-up", () => {
    const who = auth.createAccount("quiet@example.com", "long enough").id;
    const t0 = Date.now();
    const old = [linked("quiet-1", who, t0), linked("quiet-2", who, t0), linked("quiet-3", who, t0)];
    expect(apps.listGrants(who, t0)).toHaveLength(3);
    // Its apps never came back before their refresh tokens ran out.
    const late = t0 + 90 * 86_400_000 + 1;
    expect(apps.listGrants(who, late)).toEqual([]);
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE account_id = ?").get(who)).toEqual({ n: 3 });
    const swept = globalThis as { __fuobeAppsSwept?: number };
    const before = swept.__fuobeAppsSwept;
    try {
      // The clean-up is held back here: a new link clears the account's own spent ones all the same, so they never count toward its 50.
      swept.__fuobeAppsSwept = late;
      const fresh = linked("quiet-4", who, late);
      expect(apps.listGrants(who, late).map((g) => g.id)).toEqual([fresh.grant.id]);
      expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE account_id = ?").get(who)).toEqual({ n: 1 });
      for (const t of old) expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(t.grant.id)).toEqual({ n: 0 });
      // The clean-up itself (any link flow runs it): every account's spent grants go.
      const idle = auth.createAccount("idle@example.com", "long enough").id;
      const gone = linked("idle-1", idle, late);
      const later = late + 90 * 86_400_000 + 1;
      swept.__fuobeAppsSwept = 0;
      apps.startDevice({ appName: "Fuobe", appVersion: null, installId: null }, later);
      expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE id IN (?, ?)").get(gone.grant.id, fresh.grant.id)).toEqual({ n: 0 });
      authDb().prepare("DELETE FROM account_app_devices").run();
    } finally {
      swept.__fuobeAppsSwept = before;
    }
  });

  it("go with their account", () => {
    const who = auth.createAccount("leaving@example.com", "long enough").id;
    const t = linked("leaving", who);
    apps.issueCode(who, linkRequest(verifier(), { install_id: "leaving-2" }));
    auth.deleteAccount(who);
    expect(apps.grantOfAccessToken(t.accessToken)).toBeNull();
    for (const table of ["account_app_grants", "account_app_codes"]) expect(authDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = ?`).get(who), table).toEqual({ n: 0 });
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ?").get(t.grant.id)).toEqual({ n: 0 });
  });
});

describe("two servers on one database", () => {
  // A second connection to the same file, as a second server process has. It takes the place of the first while `fn` runs.
  const g = globalThis as { __fuobeDb?: Database.Database };
  let first: Database.Database;
  let second: Database.Database;
  beforeAll(() => {
    first = db();
    g.__fuobeDb = undefined;
    second = db();
    g.__fuobeDb = first;
    expect(second).not.toBe(first);
    // It waits for the write lock only a moment here (a server waits seconds).
    second.pragma("busy_timeout = 50");
  });
  afterAll(() => {
    g.__fuobeDb = first;
    second.close();
  });
  const onSecond = <T,>(fn: () => T): T => {
    g.__fuobeDb = second;
    try {
      return fn();
    } finally {
      g.__fuobeDb = first;
    }
  };
  const busy = (fn: () => unknown): string => {
    try {
      fn();
      return "ran";
    } catch (e) {
      return String((e as { code?: string }).code);
    }
  };

  it("trade the same code at once: one is given tokens, the other waits its turn and gets none", () => {
    const v = verifier();
    const code = apps.issueCode(account, linkRequest(v, { install_id: "race-code" }))!;
    let other = "";
    // The second server's trade arrives while the first is in the middle of its own.
    const won = apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, () => {
      other = busy(() => onSecond(() => apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live)));
      return true;
    });
    expect(won.ok).toBe(true);
    expect(other).toBe("SQLITE_BUSY");
    // Its turn comes once the first is done: the code was used.
    expect(onSecond(() => apps.tradeCode({ code, verifier: v, redirectUri: CALLBACK }, live))).toEqual({ ok: false, why: "used" });
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_grants WHERE install_id = 'race-code'").get()).toEqual({ n: 0 });
  });

  it("use the same refresh token at once: one is given the new pair, the other none", () => {
    const t = linked("race-refresh");
    let other = "";
    const won = apps.refreshTokens(t.refreshToken, () => {
      other = busy(() => onSecond(() => apps.refreshTokens(t.refreshToken, live)));
      return true;
    });
    expect(won.ok).toBe(true);
    expect(other).toBe("SQLITE_BUSY");
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ? AND kind = 'refresh' AND used_at IS NULL").get(t.grant.id)).toEqual({ n: 1 });
    // Its turn: read as a second try of a renewal whose answer was lost (nothing the first gave was used yet), it gets a
    // new pair, and the first one ends. Never two live pairs.
    const late = onSecond(() => apps.refreshTokens(t.refreshToken, live));
    expect(late.ok).toBe(true);
    if (won.ok) expect(apps.grantOfAccessToken(won.tokens.accessToken)).toBeNull();
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM account_app_tokens WHERE grant_id = ? AND kind = 'refresh' AND used_at IS NULL").get(t.grant.id)).toEqual({ n: 1 });
    // The first pair's refresh token, sent afterwards, went two ways: that ends the link.
    if (won.ok) expect(onSecond(() => apps.refreshTokens(won.tokens.refreshToken, live))).toEqual({ ok: false, why: "reused", grantId: t.grant.id });
  });
});

describe("a typed code", () => {
  it("is 8 easy letters, found whatever the spacing and case, and only while it waits", () => {
    const t0 = Date.now();
    const d = apps.startDevice({ appName: "Render box", appVersion: "0.1.0", installId: "dev-1" }, t0)!;
    expect(d.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
    expect(d.deviceCode).toMatch(/^[\w-]{43}$/);
    expect(d).toMatchObject({ expiresIn: 600, interval: 5 });
    expect(lib.showUserCode(d.userCode)).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
    const typed = ` ${d.userCode.slice(0, 4).toLowerCase()} - ${d.userCode.slice(4)} `;
    expect(apps.deviceForUserCode(typed, t0)).toMatchObject({ appName: "Render box" });
    expect(apps.deviceForUserCode("AEIOUAEI", t0)).toBeNull();
    expect(apps.deviceForUserCode("BCDF", t0)).toBeNull();
    expect(apps.deviceForUserCode(d.userCode, t0 + 600_001)).toBeNull();
    const bytes = dbBytes(dir);
    expect(bytes).not.toContain(d.deviceCode);
    expect(bytes).not.toContain(d.userCode);
  });

  it("waits, slows an app that asks too often, then gives the tokens once", () => {
    const t0 = Date.now();
    const d = apps.startDevice({ appName: "Fuobe", appVersion: null, installId: "dev-2" }, t0)!;
    expect(apps.pollDevice(d.deviceCode, live, t0 + 1000)).toEqual({ state: "pending" });
    expect(apps.pollDevice(d.deviceCode, live, t0 + 2000)).toEqual({ state: "slow_down", interval: 10 });
    expect(apps.pollDevice(d.deviceCode, live, t0 + 13_000)).toEqual({ state: "pending" });
    const id = apps.deviceForUserCode(d.userCode, t0)!.id;
    expect(apps.decideDevice(id, account, true, t0 + 14_000)).toBe(true);
    // Answered: the code leads nowhere any more, and a second answer changes nothing.
    expect(apps.deviceForUserCode(d.userCode, t0 + 14_000)).toBeNull();
    expect(apps.decideDevice(id, other, true, t0 + 14_500)).toBe(false);
    const got = apps.pollDevice(d.deviceCode, live, t0 + 24_000);
    expect(got.state).toBe("tokens");
    if (got.state !== "tokens") return;
    expect(got.tokens.grant).toMatchObject({ accountId: account, appAddress: null, appName: "Fuobe", installId: "dev-2" });
    expect(apps.grantOfAccessToken(got.tokens.accessToken, t0 + 24_000)?.id).toBe(got.tokens.grant.id);
    // Asked again after its tokens were given: nothing, and that grant ends.
    expect(apps.pollDevice(d.deviceCode, live, t0 + 30_000)).toEqual({ state: "invalid" });
    expect(apps.grantOfAccessToken(got.tokens.accessToken, t0 + 30_000)).toBeNull();
  });

  it("answers denied after Not now, expired past its ten minutes, and invalid for a code nobody gave", () => {
    const t0 = Date.now();
    const no = apps.startDevice({ appName: "Fuobe", appVersion: null, installId: null }, t0)!;
    expect(apps.decideDevice(apps.deviceForUserCode(no.userCode, t0)!.id, account, false, t0)).toBe(true);
    expect(apps.pollDevice(no.deviceCode, live, t0 + 6000)).toEqual({ state: "denied" });
    const late = apps.startDevice({ appName: "Fuobe", appVersion: null, installId: null }, t0)!;
    expect(apps.pollDevice(late.deviceCode, live, t0 + 600_001)).toEqual({ state: "expired" });
    expect(apps.decideDevice(apps.pendingDevice("0".repeat(18), t0)?.id ?? "0".repeat(18), account, true, t0)).toBe(false);
    expect(apps.pollDevice(crypto.randomBytes(32).toString("base64url"), live, t0)).toEqual({ state: "invalid" });
    expect(apps.pollDevice("", live, t0)).toEqual({ state: "invalid" });
    // Allowed by an account that was then switched off: nothing.
    const off = apps.startDevice({ appName: "Fuobe", appVersion: null, installId: null }, t0)!;
    apps.decideDevice(apps.deviceForUserCode(off.userCode, t0)!.id, account, true, t0);
    expect(apps.pollDevice(off.deviceCode, () => false, t0 + 6000)).toEqual({ state: "denied" });
  });

  it("answers a code nobody gave without the write lock, and names the request a code belongs to by reading only", () => {
    const d = apps.startDevice({ appName: "Render box", appVersion: null, installId: null })!;
    const spy = vi.spyOn(db(), "transaction");
    try {
      for (const odd of [crypto.randomBytes(32).toString("base64url"), "nope", "", null]) {
        expect(apps.pollDevice(odd, live)).toEqual({ state: "invalid" });
        expect(apps.deviceOfCode(odd)).toBeNull();
      }
      expect(apps.deviceOfCode(d.deviceCode)).toEqual({ id: apps.deviceForUserCode(d.userCode)!.id, state: "pending", expiresAt: expect.any(Number) });
      expect(spy).not.toHaveBeenCalled();
      // A code it gave is asked about under the write lock, as before.
      expect(apps.pollDevice(d.deviceCode, live)).toEqual({ state: "pending" });
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("answers a code answered Not now or past its time as read, without the write lock: neither changes again", () => {
    const t0 = Date.now();
    const started = () => apps.startDevice({ appName: "Render box", appVersion: null, installId: null }, t0)!;
    const no = started();
    expect(apps.decideDevice(apps.deviceForUserCode(no.userCode, t0)!.id, account, false, t0)).toBe(true);
    const late = started();
    const allowedLate = started();
    expect(apps.decideDevice(apps.deviceForUserCode(allowedLate.userCode, t0)!.id, account, true, t0)).toBe(true);
    const spy = vi.spyOn(db(), "transaction");
    try {
      expect(apps.pollDevice(no.deviceCode, live, t0 + 6000)).toEqual({ state: "denied" });
      expect(apps.pollDevice(late.deviceCode, live, t0 + 600_001)).toEqual({ state: "expired" });
      expect(apps.pollDevice(allowedLate.deviceCode, live, t0 + 600_001)).toEqual({ state: "expired" });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    // The request as the token route read it is what the ask goes by: a code that waits is asked under the lock.
    const waiting = started();
    const seen = apps.deviceOfCode(waiting.deviceCode);
    expect(seen).toMatchObject({ state: "pending" });
    expect(apps.pollDevice(waiting.deviceCode, live, t0 + 1000, seen)).toEqual({ state: "pending" });
    expect(apps.pollDevice(waiting.deviceCode, live, t0 + 600_001, seen)).toEqual({ state: "expired" });
  });

  it("slows an app that asks too soon by DEVICE_SLOWER_S each time, to DEVICE_MAX_INTERVAL_S at most", () => {
    const t0 = Date.now();
    const d = apps.startDevice({ appName: "Render box", appVersion: null, installId: null }, t0)!;
    expect(apps.pollDevice(d.deviceCode, live, t0)).toEqual({ state: "pending" });
    let interval = lib.DEVICE_INTERVAL_S;
    for (let i = 1; i <= 20; i++) {
      interval = Math.min(lib.DEVICE_MAX_INTERVAL_S, interval + lib.DEVICE_SLOWER_S);
      expect(apps.pollDevice(d.deviceCode, live, t0 + i)).toEqual({ state: "slow_down", interval });
    }
    expect(interval).toBe(lib.DEVICE_MAX_INTERVAL_S);
  });
});

describe("a token acts as its account, on the linked apps' API only", () => {
  const req = (path: string, token?: string, extra: Record<string, string> = {}) => new Request(`http://localhost:3000${path}`, { headers: { host: "localhost:3000", ...(token && { authorization: `Bearer ${token}` }), ...extra } });
  const on = () => {
    process.env.FUOBE_PUBLIC_SIGNUP = "1";
    process.env.FUOBE_ACCOUNT_APPS = "1";
  };

  it("is on only with FUOBE_ACCOUNT_APPS=1 and public sign-up", () => {
    expect(auth.accountAppsOn("localhost:3000")).toBe(false);
    process.env.FUOBE_ACCOUNT_APPS = "1";
    expect(auth.accountAppsOn("localhost:3000")).toBe(false);
    process.env.FUOBE_PUBLIC_SIGNUP = "1";
    expect(auth.accountAppsOn("localhost:3000")).toBe(true);
    process.env.FUOBE_ACCOUNT_APPS = "0";
    expect(auth.accountAppsOn("localhost:3000")).toBe(false);
    delete process.env.FUOBE_ACCOUNT_APPS;
    expect(auth.accountAppsOn("localhost:3000")).toBe(false);
  });

  it("makes a request under /api/v1/ the account's, and no other request", () => {
    on();
    const t = linked("viewer-1");
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toMatchObject({ kind: "account", account: { id: account } });
    expect(auth.requestAccount(req("/api/v1/runs", t.accessToken))?.id).toBe(account);
    for (const p of ["/api/generations", "/api/account/apps", "/api/auth/me", "/api/settings", "/api/v1", "/api/v10/runs", "/", "/settings"]) {
      expect(auth.requestViewer(req(p, t.accessToken)), p).toEqual({ kind: "guest" });
      expect(auth.requestAccount(req(p, t.accessToken)), p).toBeNull();
      expect(auth.linkedApp(req(p, t.accessToken)), p).toBeNull();
    }
  });

  it("is never the owner, and the owner's cookie beside it is ignored", () => {
    on();
    const t = linked("viewer-2");
    const owner = auth.createSession().value;
    const cookie = { cookie: `${auth.SESSION_COOKIE}=${owner}` };
    expect(auth.requestViewer(req("/api/settings", undefined, cookie))).toEqual({ kind: "owner" });
    expect(auth.requestViewer(req("/api/settings", t.accessToken, cookie))).toEqual({ kind: "guest" });
    expect(auth.isOwnerRequest(req("/api/settings", t.accessToken, cookie), owner)).toBe(false);
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken, cookie))).toMatchObject({ kind: "account", account: { id: account } });
    expect(auth.validToken(`Bearer ${t.accessToken}`)).toBe(false);
    expect(auth.validToken(`Bearer ${t.refreshToken}`)).toBe(false);
    // The owner's own tokens never start like an app's.
    for (let i = 0; i < 200; i++) expect(auth.createToken(`t${i}`).token).not.toMatch(/^fuobe_(app|apr|adm|wkr)_/i);
  });

  it("a refresh token, a wrong token, a removed grant and a switched-off account are nobody", () => {
    on();
    const t = linked("viewer-3");
    expect(auth.requestViewer(req("/api/v1/runs", t.refreshToken))).toEqual({ kind: "guest" });
    expect(auth.requestViewer(req("/api/v1/runs", `fuobe_app_${crypto.randomBytes(32).toString("base64url")}`))).toEqual({ kind: "guest" });
    expect(auth.requestViewer(req("/api/v1/runs", `${t.accessToken}x`))).toEqual({ kind: "guest" });
    auth.setAccountDisabled(account, true);
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toEqual({ kind: "guest" });
    auth.setAccountDisabled(account, false);
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toMatchObject({ kind: "account" });
    apps.revokeGrant(account, t.grant.id);
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toEqual({ kind: "guest" });
  });

  it("stops while linked apps or public sign-up are off", () => {
    on();
    const t = linked("viewer-4");
    delete process.env.FUOBE_ACCOUNT_APPS;
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toEqual({ kind: "guest" });
    process.env.FUOBE_ACCOUNT_APPS = "1";
    process.env.FUOBE_PUBLIC_SIGNUP = "0";
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toEqual({ kind: "guest" });
    process.env.FUOBE_PUBLIC_SIGNUP = "1";
    expect(auth.requestViewer(req("/api/v1/runs", t.accessToken))).toMatchObject({ kind: "account" });
  });

  it("appViewer gives a route the account, the grant and the origin, and notes what the app sent", async () => {
    on();
    const t = linked("viewer-5");
    const r = req("/api/v1/runs", t.accessToken, { "x-fuobe-app-version": "0.3.0+def", "x-fuobe-install": "viewer-5" });
    const v = requests.appViewer(r);
    if (v instanceof Response) throw new Error("refused");
    expect(v.account.id).toBe(account);
    expect(v.origin).toEqual({ kind: "app", grant: t.grant.id, name: "Sketchpad", address: "http://localhost:3412", version: "0.3.0+def" });
    expect(requests.runOriginOf(r)).toEqual(v.origin);
    const inner = requests.linkedRequest(v, "http://localhost/api/generations", { method: "POST", body: "{}" });
    expect(auth.requestViewer(inner)).toMatchObject({ kind: "account", account: { id: account } });
    expect(requests.runOriginOf(inner)).toEqual(v.origin);
    const none = requests.appViewer(req("/api/v1/runs"));
    expect(none instanceof Response && none.status).toBe(401);
    expect(none instanceof Response && (await none.json())).toEqual({ error: "Sign in again to keep going.", code: "sign-in-again" });
    delete process.env.FUOBE_ACCOUNT_APPS;
    const off = requests.appViewer(req("/api/v1/runs", t.accessToken));
    expect(off instanceof Response && off.status).toBe(404);
  });
});

describe("the page a sign-in comes back to", () => {
  it("is in a cookie only this server can make, for 20 minutes", () => {
    const path = `/link/allow?${lib.linkRequestQuery(linkRequest(verifier()))}`;
    const now = Date.now();
    const value = requests.returnCookieValue(path, now)!;
    expect(value).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(requests.readReturnCookie(value, now)).toBe(path);
    expect(requests.readReturnCookie(value, now + requests.RETURN_MS + 1)).toBeNull();
    expect(requests.readReturnCookie(`${value}x`, now)).toBeNull();
    const [body] = value.split(".");
    const forged = Buffer.from(JSON.stringify({ next: "/link/allow?redirect_uri=https://evil.example/api/link/callback", exp: now + 1000 })).toString("base64url");
    expect(requests.readReturnCookie(`${forged}.${value.split(".")[1]}`, now)).toBeNull();
    expect(requests.readReturnCookie(body, now)).toBeNull();
    expect(requests.returnCookieValue("/settings", now)).toBeNull();
    expect(requests.returnCookieValue("https://evil.example/link/code", now)).toBeNull();
    expect(requests.returnSetCookie(value, true)).toContain("HttpOnly; SameSite=Lax; Secure");
    expect(requests.returnSetCookie(null, false)).toBe("fuobe_link=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
  });
});

describe("the Allow press", () => {
  it("carries a token made for one session and one request, for ten minutes", () => {
    const session = auth.createSession(account).value;
    const now = Date.now();
    const subject = lib.linkRequestQuery(linkRequest(verifier()));
    const token = requests.allowToken(session, subject, now);
    expect(requests.allowTokenOk(token, session, subject, now)).toBe(true);
    expect(requests.allowTokenOk(token, auth.createSession(other).value, subject, now)).toBe(false);
    expect(requests.allowTokenOk(token, session, lib.linkRequestQuery(linkRequest(verifier())), now)).toBe(false);
    expect(requests.allowTokenOk(token, session, "device:0123456789abcdef01", now)).toBe(false);
    expect(requests.allowTokenOk(token, session, subject, now + requests.ALLOW_MS + 1)).toBe(false);
    expect(requests.allowTokenOk(token, undefined, subject, now)).toBe(false);
    expect(requests.allowTokenOk(`${now + 10 ** 9}.${token.split(".")[1]}`, session, subject, now)).toBe(false);
    for (const odd of [null, 1, "", "x", ".", `${now}.`]) expect(requests.allowTokenOk(odd, session, subject, now)).toBe(false);
  });
});

describe("where a run came from", () => {
  const origin = { kind: "app" as const, grant: "0123456789abcdef01", name: "Fuobe", address: "http://localhost:3412", version: "0.1.0" };
  const base = { feature: "image", modelId: "m" };

  it("is stamped on the run by the server, and its later steps carry it", () => {
    const row = withRunStamp({ origin }, () => stamped(base));
    expect(row.origin).toEqual(origin);
    expect(stampOf(row).origin).toEqual(origin);
    expect(withRunStamp(stampOf(row), () => stamped(base)).origin).toEqual(origin);
  });

  it("is never what a stored or a sent request says it is", () => {
    const sent = { ...base, origin };
    expect(stamped(sent).origin).toBeUndefined();
    expect(withRunStamp({}, () => stamped(sent)).origin).toBeUndefined();
    expect(withoutStamp(sent)).toEqual(base);
  });

  it("holds a linked app only", () => {
    expect(originOf(origin)).toEqual(origin);
    expect(originOf({ kind: "app", grant: "g" })).toEqual({ kind: "app", grant: "g" });
    for (const odd of [null, "app", {}, { kind: "site", grant: "g" }, { kind: "app" }, { kind: "app", grant: 5 }]) expect(originOf(odd)).toBeUndefined();
    expect(originOf({ ...origin, address: "x".repeat(400), extra: 1 })).toEqual({ kind: "app", grant: origin.grant, name: "Fuobe", version: "0.1.0" });
  });
});
