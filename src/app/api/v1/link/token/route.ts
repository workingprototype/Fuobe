import { APP_SCOPES, DEVICE_MAX_INTERVAL_S } from "@/lib/account-apps";
import { deviceOfCode, grantOfRefreshToken, pollDevice, refreshTokens, tradeCheck, tradeCode, type AppTokens } from "@/server/account-apps";
import { addressCeiling, addressHit, LINK_LIMITS, LINK_WINDOW_MS, linkError, linkOff, ownLimit, readLinkFields, slowDown, tooMany } from "@/server/account-app-requests";
import { accountAppsOn, accountById } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * The linked apps' token route (docs/public-signup.md "Linked apps"). An app's own server calls it, with no session:
 *
 * - `grant_type=authorization_code` with `code`, `code_verifier` and the same `redirect_uri`: the code an Allow answered
 *   with, traded once within its minute for an access token (an hour) and a refresh token. A trade with another
 *   verifier or address is refused and changes nothing: the app can still trade the code with the right ones.
 * - `grant_type=refresh_token` with `refresh_token`: a new pair. The old refresh token ends; one sent a second time ends
 *   the whole grant, unless the answer to its first use was lost: sent again within 5 minutes, before any token of the
 *   link was used since, it gives a new pair, and the pair that was lost ends (account-apps.ts refreshTokens). To end
 *   its link, an app uses `POST /api/v1/link/revoke`.
 * - `grant_type=device_code` with `device_code`: asks whether a typed code was allowed yet. `pending`, `slow_down`,
 *   `denied`, `expired`, or the tokens.
 *
 * The body is JSON or a form. Every refusal is `{ error, code }`. 404 while linked apps are off.
 *
 * Limits (LINK_LIMITS): each call is counted for what it carries, so one server that many people use isn't slowed by
 * its own number of people, nor by anyone else's calls from its address.
 *
 * - First, every call from the address (`tokenCeiling`, behind a trusted proxy only), before anything is looked up: past
 *   it, a typed code's ask is told to slow down to the longest wait, whatever its code, and any other call gets 429.
 *   Nothing is read to say so.
 * - A call that carries nothing this Fuobe knows is a miss, counted per address (`tokenMisses`; for every caller
 *   together without a trusted proxy). So is a trade with another verifier or address: anyone who saw a code could
 *   send one, so it never uses up the account's trades.
 * - A typed code's asks are counted for that code (`asksPerCode`; past it, slow_down without a write), a refresh for its
 *   link (`refreshPerLink`), and a trade that passes its check for the code's account (`tradesPerAccount`).
 * - A refresh with a token that no longer works is never a miss: it is always told to sign in again, so an app learns
 *   that its person's link ended (Sign everyone out ends every link at once). Only the ceiling holds those; a refresh
 *   token can't be guessed.
 */

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const MAX_BODY = 8 * 1024;

const FIELDS = ["grant_type", "code", "code_verifier", "redirect_uri", "refresh_token", "device_code"] as const;
const DEVICE_GRANTS = new Set(["device_code", "urn:ietf:params:oauth:grant-type:device_code"]);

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
  const body = await readLinkFields(request, FIELDS, MAX_BODY);
  const asksDevice = !!body?.grant_type && DEVICE_GRANTS.has(body.grant_type);
  // The address's ceiling, decided on the body alone: it says nothing of whether a code or a token is known.
  const all = addressCeiling(request, "link-token:all", LINK_LIMITS.tokenCeiling, LINK_WINDOW_MS);
  if (!all.ok) return asksDevice ? slowDown(DEVICE_MAX_INTERVAL_S) : tooMany(all.retryAfterS);
  /** A call that carries nothing this Fuobe knows: counted for its address, and answered `answer` while within it. */
  const miss = (answer: Response): Response => {
    const r = addressHit(request, "link-token:miss", LINK_LIMITS.tokenMisses, LINK_LIMITS.tokenMissesShared, LINK_WINDOW_MS);
    return r.ok ? answer : tooMany(r.retryAfterS);
  };
  if (!body?.grant_type) return miss(linkError(400, "Send grant_type with the request, as JSON or a form.", "invalid_request"));

  if (body.grant_type === "authorization_code") {
    const trade = { code: body.code, verifier: body.code_verifier, redirectUri: body.redirect_uri };
    const check = tradeCheck(trade);
    // A code nobody gave, or one sent with another verifier or address (which changes nothing): the address's miss.
    if (typeof check === "string") return miss(ended());
    const limited = ownLimit(`link-token:trade:${check.accountId}`, LINK_LIMITS.tradesPerAccount, LINK_WINDOW_MS);
    if (limited) return limited;
    const r = tradeCode(trade, live);
    return r.ok ? tokensAnswer(r.tokens) : ended();
  }
  if (body.grant_type === "refresh_token") {
    const grant = grantOfRefreshToken(body.refresh_token);
    // Never a miss: an app always learns that its link ended.
    if (!grant) return signInAgain();
    const limited = ownLimit(`link-token:grant:${grant}`, LINK_LIMITS.refreshPerLink, LINK_WINDOW_MS);
    if (limited) return limited;
    const r = refreshTokens(body.refresh_token, live);
    return r.ok ? tokensAnswer(r.tokens) : signInAgain();
  }
  if (asksDevice) {
    const device = deviceOfCode(body.device_code);
    if (!device) return miss(ended());
    // Asked about far too often: the longest wait, said without a write. Else it is asked as it was read.
    if (!hit(`link-token:ask:${device.id}`, LINK_LIMITS.asksPerCode, LINK_WINDOW_MS).ok) return slowDown(DEVICE_MAX_INTERVAL_S);
    const r = pollDevice(body.device_code, live, Date.now(), device);
    switch (r.state) {
      case "tokens":
        return tokensAnswer(r.tokens);
      case "pending":
        return linkError(400, "Waiting for the code to be typed.", "pending");
      case "slow_down":
        return slowDown(r.interval);
      case "denied":
        return linkError(400, "The answer was Not now. Ask for a new code to try again.", "denied");
      case "expired":
        return linkError(400, "That code has run out. Ask for a new one.", "expired");
      default:
        return ended();
    }
  }
  return miss(linkError(400, "This grant_type isn't one this route takes.", "unsupported_grant_type"));
}
