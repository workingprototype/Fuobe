import { endOwnGrant, grantOfAppToken } from "@/server/account-apps";
import { addressCeiling, addressHit, LINK_LIMITS, LINK_WINDOW_MS, linkError, linkOff, ownLimit, readLinkFields, tooMany } from "@/server/account-app-requests";
import { accountAppsOn } from "@/server/auth";

/**
 * A linked app ends its own link (docs/public-signup.md "Linked apps"), as when the person signs out in the app: its
 * grant is removed with every token it had, at once, as **Remove** in Connected apps does. Called with no session, by
 * the app itself:
 *
 * - `Authorization: Bearer <access token>`, or
 * - `token` in the body (JSON or a form): its access token or its refresh token, also one past its time (an app whose
 *   access token has run out sends its refresh token).
 *
 * A token names only the link it was given for, so an app ends its own link and no other. The answer is
 * `{ ended: true }` when the link ended now, `{ ended: false }` when the token names no link (one that ended already,
 * or no token of this Fuobe's): either way the app forgets its tokens. A request with no token at all is
 * `invalid_request` (400), and while linked apps are off it is 404 `not-here`.
 *
 * Limits (LINK_LIMITS): every call from one address first (`revokeCeiling`, behind a trusted proxy only), before its
 * token is looked up; then a call with a linked app's own token is counted for that app (`revokePerLink`), and any other
 * for its address (`revokeMisses`; for every caller together without a trusted proxy), so nobody else's calls use up an
 * app's own.
 */

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
const MAX_BODY = 8 * 1024;

export async function POST(request: Request): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const body = await readLinkFields(request, ["token"] as const, MAX_BODY);
  const all = addressCeiling(request, "link-revoke:all", LINK_LIMITS.revokeCeiling, LINK_WINDOW_MS);
  if (!all.ok) return tooMany(all.retryAfterS);
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const token = body?.token || bearer;
  const grant = token ? grantOfAppToken(token) : null;
  if (grant) {
    const limited = ownLimit(`link-revoke:grant:${grant}`, LINK_LIMITS.revokePerLink, LINK_WINDOW_MS);
    if (limited) return limited;
    return Response.json({ ended: endOwnGrant(grant) }, { headers: NO_STORE });
  }
  const missed = addressHit(request, "link-revoke:miss", LINK_LIMITS.revokeMisses, LINK_LIMITS.revokeMissesShared, LINK_WINDOW_MS);
  if (!missed.ok) return tooMany(missed.retryAfterS);
  if (!token) return linkError(400, "Send the app's token, as Authorization: Bearer or as token in the body.", "invalid_request");
  return Response.json({ ended: false }, { headers: NO_STORE });
}
