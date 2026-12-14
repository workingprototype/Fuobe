import "server-only";
import crypto from "node:crypto";
import { linkReturnPath, MAX_APP_VERSION, MAX_INSTALL_ID, cleanToken } from "@/lib/account-apps";
import type { RunOrigin } from "@/lib/catalog/types";
import { noteGrantSeen, type AppGrant } from "./account-apps";
import { accountAppsOn, accountRequest, installMac, linkedApp, LoginGuard, type Account } from "./auth";
import { hit } from "./rate";
import { originOf } from "./run-stamp";

/**
 * What the linked apps' routes and pages share (docs/public-signup.md "Linked apps"): their answers, their limits, who
 * a request with an app's token is, the page a sign-in comes back to, and the token that goes with an Allow press.
 */

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The country a request came from, as the proxy in front of this install says it (Cloudflare's `cf-ipcountry`), only
 * behind a proxy this install trusts (FUOBE_TRUST_PROXY=1): else anyone could send the header. Null when none is known.
 */
export function askedCountry(headers: Headers, trustProxy = process.env.FUOBE_TRUST_PROXY === "1"): string | null {
  if (!trustProxy) return null;
  const c = (headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "T1" ? c : null;
}

/** One shape for every refusal: a plain sentence and a code that stays the same. */
export function linkError(status: number, error: string, code: string, extra: { headers?: Record<string, string>; body?: Record<string, unknown> } = {}): Response {
  return Response.json({ error, code, ...extra.body }, { status, headers: { ...NO_STORE, ...extra.headers } });
}

/** What every linked-app route answers while linked apps are off: as if it weren't there. */
export const linkOff = () => linkError(404, "Linking apps isn't available here.", "not-here");

export const tooMany = (retryAfterS: number) =>
  linkError(429, "That's a lot at once. Try again in a moment.", "too-many", { headers: { "Retry-After": String(Math.max(1, retryAfterS)) } });

/**
 * A limit per visitor: by address behind a trusted proxy (FUOBE_TRUST_PROXY), else one budget for everyone, `shared`
 * times larger. Null when the request fits; the 429 otherwise.
 */
export function visitorLimit(request: Request, name: string, limit: number, windowMs: number, shared = 10): Response | null {
  const key = LoginGuard.clientKey(request.headers);
  const r = key === LoginGuard.DIRECT ? hit(`${name}:shared`, limit * shared, windowMs) : hit(`${name}:${key}`, limit, windowMs);
  return r.ok ? null : tooMany(r.retryAfterS);
}

/**
 * A limit for one linked app's own calls (`key`: its grant), and the caller's address beside it where the server can
 * tell addresses apart. It draws on no budget that callers share, so nobody else's calls use up an app's own.
 */
export function grantLimit(request: Request, name: string, key: string, limit: number, addressLimit: number, windowMs: number): Response | null {
  const own = hit(`${name}:grant:${key}`, limit, windowMs);
  if (!own.ok) return tooMany(own.retryAfterS);
  const address = LoginGuard.clientKey(request.headers);
  if (address === LoginGuard.DIRECT) return null;
  const r = hit(`${name}:${address}`, addressLimit, windowMs);
  return r.ok ? null : tooMany(r.retryAfterS);
}

/** The body's text, read no further than `max` bytes. Null for none, or for more. */
async function readText(request: Request, max: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      parts.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * The fields a link route takes from an app's own server (`POST /api/v1/link/token`, `/api/v1/link/revoke`), from a
 * JSON body or a form: strings only, nothing past `max` bytes. Null for anything else.
 */
export async function readLinkFields<F extends string>(request: Request, fields: readonly F[], max: number): Promise<Partial<Record<F, string>> | null> {
  const text = await readText(request, max);
  if (!text) return null;
  let raw: Record<string, unknown>;
  if ((request.headers.get("content-type") ?? "").toLowerCase().includes("application/x-www-form-urlencoded")) raw = Object.fromEntries(new URLSearchParams(text));
  else {
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) return null;
      raw = v as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const out: Partial<Record<F, string>> = {};
  for (const k of fields) if (typeof raw[k] === "string") out[k] = raw[k];
  return out;
}

// ---------------------------------------------------------------------------
// A request with an app's token

/** Who a linked app's request is: the account, the grant, and the origin its runs are stamped with. */
export interface LinkedViewer {
  account: Account;
  grant: AppGrant;
  origin: RunOrigin;
}

/** The origin a grant's runs carry (run-stamp.ts): the grant, and the app as it is now. */
export const originOfGrant = (g: AppGrant): RunOrigin => ({
  kind: "app",
  grant: g.id,
  name: g.appName,
  ...(g.appAddress && { address: g.appAddress }),
  ...(g.appVersion && { version: g.appVersion }),
});

/**
 * The answer for a request whose app token isn't live (unknown, past its hour, its app removed, its account switched
 * off or gone): 401 `sign-in-again`, so the app refreshes or links again. 404 while linked apps are off.
 */
export function notLinked(request: Request): Response {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  return linkError(401, "Sign in again to keep going.", "sign-in-again", { headers: { "WWW-Authenticate": 'Bearer realm="fuobe-app"' } });
}

const ORIGINS = new WeakMap<Request, RunOrigin>();

/** The linked app a request was made for, when one was: the run it makes is stamped with it. */
export const runOriginOf = (request: Request): RunOrigin | undefined => ORIGINS.get(request);

/**
 * For a route of the linked apps' API (/api/v1/): the account and grant behind the request's access token, or the
 * answer to send instead (404 while linked apps are off, 401 `sign-in-again` for a token that isn't live). Writes the
 * version and install id the app sent (X-Fuobe-App-Version, X-Fuobe-Install) to its grant.
 */
export function appViewer(request: Request): LinkedViewer | Response {
  const linked = linkedApp(request);
  if (!linked) return notLinked(request);
  const grant = noteGrantSeen(linked.grant, {
    appVersion: cleanToken(request.headers.get("x-fuobe-app-version"), MAX_APP_VERSION),
    installId: cleanToken(request.headers.get("x-fuobe-install"), MAX_INSTALL_ID),
  });
  const origin = originOfGrant(grant);
  ORIGINS.set(request, origin);
  return { account: linked.account, grant, origin };
}

/**
 * A request this server makes for a linked app, to one of the site's own routes: read as the account's own (auth.ts
 * accountRequest), and the run it makes carries the app's origin.
 */
export function linkedRequest(viewer: LinkedViewer, url: string, init: RequestInit): Request {
  const request = accountRequest(viewer.account, url, init);
  ORIGINS.set(request, viewer.origin);
  return request;
}

/**
 * A request this server makes by itself from a stored run (a re-run, a run made again in another place): the run it
 * makes carries the stored run's origin. Read from the stored run, never from a request.
 */
export function withStoredOrigin(request: Request, stored: { origin?: unknown }): Request {
  const origin = originOf(stored.origin);
  if (origin) ORIGINS.set(request, origin);
  return request;
}

// ---------------------------------------------------------------------------
// The page a sign-in comes back to

/**
 * Where a visitor who came to link an app goes once signed in: set in a short-lived HttpOnly cookie signed with the
 * install's secret, so it holds through sign-up, a provider's sign-in and any step between.
 */
export const RETURN_COOKIE = "fuobe_link";
export const RETURN_MS = 20 * 60_000;

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** The cookie's value for a page of the link flow, or null when `next` isn't one. */
export function returnCookieValue(next: string, now = Date.now()): string | null {
  const path = linkReturnPath(next);
  if (!path) return null;
  const body = b64(JSON.stringify({ next: path, exp: now + RETURN_MS }));
  return `${body}.${installMac("link-return", body)}`;
}

/** The page a cookie this server signed leads back to, while it lasts; else null. */
export function readReturnCookie(value: string | undefined, now = Date.now()): string | null {
  if (!value || value.length > 4096) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  if (!same(value.slice(dot + 1), installMac("link-return", body))) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { next?: unknown; exp?: unknown };
    if (typeof v.next !== "string" || typeof v.exp !== "number" || v.exp < now) return null;
    return linkReturnPath(v.next);
  } catch {
    return null;
  }
}

/** The return cookie in a Cookie header (one only: two mean none). */
export function returnCookieFrom(header: string | null | undefined): string | undefined {
  let found: string | undefined;
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0 || part.slice(0, eq).trim() !== RETURN_COOKIE) continue;
    if (found !== undefined) return undefined;
    found = part.slice(eq + 1).trim();
  }
  return found && /^[\w.-]+$/.test(found) ? found : undefined;
}

/** A Set-Cookie header that sets the return page (a value) or clears it (null). */
export function returnSetCookie(value: string | null, secure: boolean): string {
  const tail = `Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  return value ? `${RETURN_COOKIE}=${value}; Max-Age=${RETURN_MS / 1000}; ${tail}` : `${RETURN_COOKIE}=; Max-Age=0; ${tail}`;
}

// ---------------------------------------------------------------------------
// The Allow press

/** How long an Allow page's buttons work before the page asks again. */
export const ALLOW_MS = 10 * 60_000;

const sessionMark = (session: string) => crypto.createHash("sha256").update(session).digest("base64url");

/**
 * The token an Allow page's buttons send back: made for one signed-in session and one request (`subject`: the link
 * request as its query, or a typed code's request id), for ten minutes. A press from any other page, session or request
 * doesn't carry it.
 */
export function allowToken(session: string, subject: string, now = Date.now()): string {
  const exp = now + ALLOW_MS;
  return `${exp}.${installMac("link-allow", `${exp}.${sessionMark(session)}.${subject}`)}`;
}

export function allowTokenOk(token: unknown, session: string | undefined, subject: string, now = Date.now()): boolean {
  if (typeof token !== "string" || !session) return false;
  const dot = token.indexOf(".");
  const exp = Number(token.slice(0, dot));
  if (dot <= 0 || !Number.isFinite(exp) || exp < now || exp > now + ALLOW_MS) return false;
  return same(token.slice(dot + 1), installMac("link-allow", `${exp}.${sessionMark(session)}.${subject}`));
}
