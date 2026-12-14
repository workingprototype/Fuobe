import { z } from "zod";
import { answerUrl, linkRequestQuery, notNowGoesBack, readLinkRequest } from "@/lib/account-apps";
import { decideDevice, issueCode } from "@/server/account-apps";
import { allowTokenOk, linkError, linkOff, tooMany, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, requestViewer, sessionCookieOf } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * The press on an Allow page: **Allow** or **Not now**, from the signed-in account's own page only (its session
 * cookie, and the token /link/allow/check or /link/code/check gave that page for this very request).
 *
 * - An app that asked with a browser (`request`: /link/allow's own values): Allow answers `{ to }`, the address the
 *   request asked its answer be sent to (the one the page showed, bound to the page's token) with a code that works
 *   once within a minute and the app's `state`. Not now answers `{ to }` with `error=access_denied` only for an app
 *   on this computer or the person's own network (notNowGoesBack); for one at a public address `{ done: true,
 *   allowed: false }`, and the browser stays here.
 * - A typed code (`device`: the id /link/code/check gave): the answer is `{ done: true, allowed }`.
 *
 * A guest gets 401, the studio's owner 403. 404 while linked apps are off. 60 presses a minute per visitor, and 30 per
 * account.
 */

const PER_MINUTE = 30;
/** Presses a visitor may send a minute, signed in or not. */
const PER_VISITOR = 60;

const Field = z.string().max(600).nullish();
const Body = z.object({
  decision: z.enum(["allow", "deny"]),
  token: z.string().max(200),
  request: z
    .object({ redirect_uri: Field, code_challenge: Field, code_challenge_method: Field, state: Field, app_name: Field, app_version: Field, install_id: Field })
    .optional(),
  device: z.string().regex(/^[0-9a-f]{18}$/).optional(),
});

const NO_STORE = { "Cache-Control": "no-store" };
const reload = () => linkError(403, "This page has been open a while. Reload it and choose again.", "reload");

export async function POST(request: Request): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const limited = visitorLimit(request, "link-decide", PER_VISITOR, 60_000);
  if (limited) return limited;
  const viewer = requestViewer(request);
  if (viewer.kind === "guest") return linkError(401, "Sign in to keep going.", "sign-in");
  if (viewer.kind === "owner") return linkError(403, "Sign in with an account to link an app to it.", "owner");
  const rate = hit(`link-decide:${viewer.account.id}`, PER_MINUTE, 60_000);
  if (!rate.ok) return tooMany(rate.retryAfterS);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !!parsed.data.request === !!parsed.data.device) return linkError(400, "Open Fuobe on that computer and try again.", "invalid_request");
  const { decision, token, device } = parsed.data;
  const session = sessionCookieOf(request);
  const allow = decision === "allow";

  if (device) {
    if (!allowTokenOk(token, session, `device:${device}`)) return reload();
    if (!decideDevice(device, viewer.account.id, allow)) return linkError(409, "That code has run out. Ask the app for a new one.", "ended");
    return Response.json({ done: true, allowed: allow }, { headers: NO_STORE });
  }

  const sent = parsed.data.request!;
  const asked = readLinkRequest((k) => sent[k as keyof typeof sent] ?? null);
  if (!asked.ok) return linkError(400, "Open Fuobe on that computer and try again.", "invalid_request");
  if (!allowTokenOk(token, session, linkRequestQuery(asked.request))) return reload();
  if (!allow) {
    if (!notNowGoesBack(asked.request.address)) return Response.json({ done: true, allowed: false }, { headers: NO_STORE });
    return Response.json({ to: answerUrl(asked.request, { error: "access_denied" }) }, { headers: NO_STORE });
  }
  const code = issueCode(viewer.account.id, asked.request);
  if (!code) return tooMany(60);
  return Response.json({ to: answerUrl(asked.request, { code }) }, { headers: NO_STORE });
}
