import { APP_SCOPES } from "@/lib/account-apps";
import { grantOfRefreshToken, pollDevice, refreshTokens, tradeCode, type AppTokens } from "@/server/account-apps";
import { grantLimit, linkError, linkOff, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, accountById } from "@/server/auth";

/**
 * The linked apps' token route (docs/public-signup.md "Linked apps"). An app's own server calls it, with no session:
 *
 * - `grant_type=authorization_code` with `code`, `code_verifier` and the same `redirect_uri`: the code an Allow answered
 *   with, traded once within its minute for an access token (an hour) and a refresh token.
 * - `grant_type=refresh_token` with `refresh_token`: a new pair. The old refresh token ends; one sent a second time ends
 *   the whole grant.
 * - `grant_type=device_code` with `device_code`: asks whether a typed code was allowed yet. `pending`, `slow_down`,
 *   `denied`, `expired`, or the tokens.
 *
 * The body is JSON or a form. Every refusal is `{ error, code }`. 404 while linked apps are off.
 *
 * Limits: calls are counted per visitor (visitorLimit). A refresh with a linked app's own refresh token is counted for
 * that app instead, so other callers never use up an app's refreshes.
 */

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
/** Calls a visitor may send a minute (an app that waits for a typed code asks every 5 seconds). */
const PER_MINUTE = 60;
/** Refreshes one linked app may ask for a minute (it needs one an hour). */
const REFRESH_PER_MINUTE = 10;
const MAX_BODY = 8 * 1024;

const FIELDS = ["grant_type", "code", "code_verifier", "redirect_uri", "refresh_token", "device_code"] as const;
type Body = Partial<Record<(typeof FIELDS)[number], string>>;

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

/** The body's fields, from JSON or a form: strings only, nothing past MAX_BODY. Null for anything else. */
async function readBody(request: Request): Promise<Body | null> {
  const text = await readText(request, MAX_BODY);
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
  const out: Body = {};
  for (const k of FIELDS) if (typeof raw[k] === "string") out[k] = raw[k];
  return out;
}

/** The answer that carries tokens: the only time either is sent. */
function tokensAnswer(t: AppTokens): Response {
  return Response.json(
    {
      token_type: "Bearer",
      access_token: t.accessToken,
      expires_in: t.expiresIn,
      refresh_token: t.refreshToken,
      refresh_expires_in: t.refreshExpiresIn,
      scope: APP_SCOPES.join(" "),
      grant_id: t.grant.id,
    },
    { headers: NO_STORE },
  );
}

/** An account that exists and isn't switched off. */
const live = (accountId: string): boolean => {
  const a = accountById(accountId);
  return !!a && !a.disabled;
};

const ended = () => linkError(400, "That sign-in has ended. Start again from the app.", "invalid_grant");
const signInAgain = () => linkError(401, "Sign in again to keep going.", "sign-in-again");

export async function POST(request: Request): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const body = await readBody(request);
  // A linked app's own refresh token: counted for that app. Anything else: counted for the visitor.
  const grant = body?.grant_type === "refresh_token" ? grantOfRefreshToken(body.refresh_token) : null;
  const limited = grant ? grantLimit(request, "link-token", grant, REFRESH_PER_MINUTE, PER_MINUTE, 60_000) : visitorLimit(request, "link-token", PER_MINUTE, 60_000);
  if (limited) return limited;
  if (!body?.grant_type) return linkError(400, "Send grant_type with the request, as JSON or a form.", "invalid_request");

  if (body.grant_type === "authorization_code") {
    const r = tradeCode({ code: body.code, verifier: body.code_verifier, redirectUri: body.redirect_uri }, live);
    return r.ok ? tokensAnswer(r.tokens) : ended();
  }
  if (body.grant_type === "refresh_token") {
    const r = refreshTokens(body.refresh_token, live);
    return r.ok ? tokensAnswer(r.tokens) : signInAgain();
  }
  if (body.grant_type === "device_code" || body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
    const r = pollDevice(body.device_code, live);
    switch (r.state) {
      case "tokens":
        return tokensAnswer(r.tokens);
      case "pending":
        return linkError(400, "Waiting for the code to be typed.", "pending");
      case "slow_down":
        return linkError(400, "Ask a little less often.", "slow_down", { body: { interval: r.interval } });
      case "denied":
        return linkError(400, "The answer was Not now. Ask for a new code to try again.", "denied");
      case "expired":
        return linkError(400, "That code has run out. Ask for a new one.", "expired");
      default:
        return ended();
    }
  }
  return linkError(400, "This grant_type isn't one this route takes.", "unsupported_grant_type");
}
