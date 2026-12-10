/**
 * Linked apps: another app (another Fuobe) may act as one account, once the account's person allows it on this Fuobe
 * (docs/public-signup.md "Linked apps"). The rules both sides of the screen share, with no DOM and no `node:` modules:
 * which address may ask, what a request must hold, the code a person types, and the names of things.
 *
 * - With a browser: the app opens /link/allow (OAuth 2.0 authorization code with PKCE, a public client, no secret).
 * - Without one: the app shows a code that the person types at /link/code (device code, RFC 8628).
 */
import { hostKind } from "./page-place";

/** The path an app takes its answer at: only its origin varies. */
export const CALLBACK_PATH = "/api/link/callback";

/** What a linked app may do: each grant names them. */
export const APP_SCOPES = ["runs", "library", "feedback"] as const;
export type AppScope = (typeof APP_SCOPES)[number];

/** An access token (sent as `Authorization: Bearer`) and a refresh token (sent only to the token route). */
export const ACCESS_PREFIX = "fuobe_app_";
export const REFRESH_PREFIX = "fuobe_apr_";

export const ACCESS_TOKEN_S = 60 * 60;
export const REFRESH_TOKEN_S = 90 * 24 * 60 * 60;
/**
 * How long after a refresh token was used the app may send it again, when the answer to that use was lost: it gets a
 * new pair, as long as the link wasn't used since (no token the lost answer gave, nor one from before it).
 */
export const REFRESH_RETRY_S = 5 * 60;
/** How long the code an Allow answers with can be traded for tokens. */
export const CODE_S = 60;
/** How long a typed code can be used, and how often its app may ask whether it was. */
export const DEVICE_S = 10 * 60;
export const DEVICE_INTERVAL_S = 5;

/** The longest a request's own values may be (the whole request stays short enough to ride through a sign-in). */
export const MAX_STATE = 256;
export const MAX_APP_NAME = 40;
export const MAX_APP_VERSION = 40;
export const MAX_INSTALL_ID = 64;
const MAX_REDIRECT = 200;

export const DEFAULT_APP_NAME = "Fuobe";

/** Why an address may not take an answer. */
export type RedirectRefusal = "not-an-address" | "path" | "plain-http";

/**
 * The address an app asks its answer be sent to: `https` on any host, or `http` on this computer (localhost, 127.0.0.1,
 * [::1]), a private network address or a local name (.local, .lan and the like). Any port. The path is always
 * CALLBACK_PATH, with no query, fragment or sign-in part. An app at any other address uses a typed code.
 */
export function checkRedirect(raw: string | null | undefined): { ok: true; redirectUri: string; address: string } | { ok: false; why: RedirectRefusal } {
  if (!raw || raw.length > MAX_REDIRECT || /[\s\\]/.test(raw)) return { ok: false, why: "not-an-address" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, why: "not-an-address" };
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname || u.username || u.password) return { ok: false, why: "not-an-address" };
  // A name is whole: no empty part ("." alone, "a..b"). One dot at its end is fine.
  if (!u.hostname.startsWith("[") && u.hostname.replace(/\.$/, "").split(".").some((label) => !label)) return { ok: false, why: "not-an-address" };
  if (u.pathname !== CALLBACK_PATH || u.search || u.hash || raw.includes("#") || raw.includes("?")) return { ok: false, why: "path" };
  if (u.protocol === "http:" && hostKind(u.hostname) === "public") return { ok: false, why: "plain-http" };
  return { ok: true, redirectUri: `${u.origin}${CALLBACK_PATH}`, address: u.origin };
}

/** A PKCE challenge: the SHA-256 of the app's verifier, base64url without padding (43 characters). */
export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE verifier (RFC 7636): 43 to 128 unreserved characters. */
export const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/** A name as an app gave it: plain letters, digits and a few marks, or the default when it holds anything else. */
export function cleanAppName(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().replace(/\s+/g, " ");
  return s && s.length <= MAX_APP_NAME && /^[\p{L}\p{N}][\p{L}\p{N} ._'()-]*$/u.test(s) ? s : DEFAULT_APP_NAME;
}

/** A version or an install id as an app gave it: printable, no spaces, or null. */
export function cleanToken(raw: string | null | undefined, max: number): string | null {
  const s = (raw ?? "").trim();
  return s && s.length <= max && /^[A-Za-z0-9][A-Za-z0-9._+:-]*$/.test(s) ? s : null;
}

/** A request to link an app, as /link/allow takes it. */
export interface LinkRequest {
  redirectUri: string;
  /** The app's origin, as the person reads it. */
  address: string;
  challenge: string;
  state: string;
  appName: string;
  appVersion: string | null;
  installId: string | null;
}

export type LinkRequestRefusal = RedirectRefusal | "request";

/** Reads a link request from /link/allow's query (or the same names in a body). */
export function readLinkRequest(get: (name: string) => string | null | undefined): { ok: true; request: LinkRequest } | { ok: false; why: LinkRequestRefusal } {
  const redirect = checkRedirect(get("redirect_uri"));
  if (!redirect.ok) return redirect;
  const challenge = get("code_challenge") ?? "";
  const state = get("state") ?? "";
  if (get("code_challenge_method") !== "S256" || !CHALLENGE.test(challenge)) return { ok: false, why: "request" };
  if (!state || state.length > MAX_STATE || !/^[\x21-\x7e]+$/.test(state)) return { ok: false, why: "request" };
  return {
    ok: true,
    request: {
      redirectUri: redirect.redirectUri,
      address: redirect.address,
      challenge,
      state,
      appName: cleanAppName(get("app_name")),
      appVersion: cleanToken(get("app_version"), MAX_APP_VERSION),
      installId: cleanToken(get("install_id"), MAX_INSTALL_ID),
    },
  };
}

/** A link request as /link/allow's query, in a fixed order (the page a sign-in comes back to). */
export function linkRequestQuery(r: LinkRequest): string {
  const q = new URLSearchParams({ redirect_uri: r.redirectUri, code_challenge: r.challenge, code_challenge_method: "S256", state: r.state, app_name: r.appName });
  if (r.appVersion) q.set("app_version", r.appVersion);
  if (r.installId) q.set("install_id", r.installId);
  return q.toString();
}

/** Where the browser goes with the app's answer: the code, or that the person chose Not now. */
export function answerUrl(r: Pick<LinkRequest, "redirectUri" | "state">, answer: { code: string } | { error: "access_denied" }): string {
  const u = new URL(r.redirectUri);
  if ("code" in answer) u.searchParams.set("code", answer.code);
  else u.searchParams.set("error", answer.error);
  u.searchParams.set("state", r.state);
  return u.toString();
}

/** The letters of a typed code: no vowels (no words), and none that reads like another. */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const USER_CODE_LENGTH = 8;

/** A typed code in one form: its 8 letters in upper case, or null when it isn't one (spaces and dashes are fine). */
export function normalizeUserCode(raw: string | null | undefined): string | null {
  const s = (raw ?? "").toUpperCase().replace(/[\s-]+/g, "");
  if (s.length !== USER_CODE_LENGTH) return null;
  for (const c of s) if (!USER_CODE_ALPHABET.includes(c)) return null;
  return s;
}

/** A code as shown and typed: "BCDF-GHJK". */
export const showUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** A linked app can open the account's library on this install: the Allow page then ends with LIBRARY_LINE. */
export const LINKED_LIBRARY = false;
export const LIBRARY_LINE = "Everything you make is in your Library.";

/** The pages of the link flow. */
export const ALLOW_PATH = "/link/allow";
export const CODE_PATH = "/link/code";

/** A path of the link flow a sign-in may come back to: the Allow page with its request, or the code page. */
export function linkReturnPath(next: string | null | undefined): string | null {
  if (!next || next.length > 1400) return null;
  let u: URL;
  try {
    u = new URL(next, "http://x");
  } catch {
    return null;
  }
  if (u.origin !== "http://x") return null;
  if (u.pathname === ALLOW_PATH) {
    const r = readLinkRequest((k) => u.searchParams.get(k));
    return r.ok ? `${ALLOW_PATH}?${linkRequestQuery(r.request)}` : null;
  }
  // The code page takes no code from its address: the person types it.
  return u.pathname === CODE_PATH ? CODE_PATH : null;
}

/** What the page says when a request can't be taken, each with its way forward. */
export const LINK_REFUSALS: Record<LinkRequestRefusal | "owner" | "code" | "ended", { title: string; text: string }> = {
  "not-an-address": { title: "This link needs a fresh start", text: "Open Fuobe on that computer and try again." },
  path: { title: "This link needs a fresh start", text: "Open Fuobe on that computer and try again." },
  request: { title: "This link needs a fresh start", text: "Open Fuobe on that computer and try again." },
  "plain-http": { title: "Link this one with a code", text: "In the app, choose to sign in with a code, then type the code it shows at /link/code here." },
  owner: { title: "Linking is for accounts", text: "You're signed in as this studio's owner. Sign in with an account to link an app to it." },
  code: { title: "Let's try that code again", text: "Check the code in the app and type it once more, or ask the app for a new one." },
  ended: { title: "This link needs a fresh start", text: "Open Fuobe on that computer and try again." },
};
