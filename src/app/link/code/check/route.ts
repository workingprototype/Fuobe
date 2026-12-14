import { z } from "zod";
import { cleanAppName } from "@/lib/account-apps";
import { deviceForUserCode } from "@/server/account-apps";
import { allowToken, linkError, linkOff, tooMany, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, LoginGuard, requestViewer, sessionCookieOf } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * The code page's **Continue**: the signed-in account typed the code an app shows. A code that waits answers with the
 * app's name, how long ago it was asked for (`askedAgoS`) and from which country (`country`, when known), the
 * request's id and the token the Allow press sends back; any other code answers 404 `no-match`.
 *
 * Every try counts, right or wrong: 10 in ten minutes per account, and 20 per address (behind a trusted proxy; else
 * 200 for everyone together). A guest gets 401, the studio's owner 403. 404 while linked apps are off.
 */

const WINDOW_MS = 10 * 60_000;
const PER_ACCOUNT = 10;
const PER_ADDRESS = 20;
const SHARED = 10 * PER_ADDRESS;
/** Calls a visitor may send a minute, signed in or not. */
const PER_VISITOR = 60;

const Body = z.object({ code: z.string().max(40) });

export async function POST(request: Request): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const limited = visitorLimit(request, "link-code-calls", PER_VISITOR, 60_000);
  if (limited) return limited;
  const viewer = requestViewer(request);
  if (viewer.kind === "guest") return linkError(401, "Sign in to keep going.", "sign-in");
  if (viewer.kind === "owner") return linkError(403, "Sign in with an account to link an app to it.", "owner");
  const session = sessionCookieOf(request);
  if (!session) return linkError(401, "Sign in to keep going.", "sign-in");
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return linkError(400, "Type the code the app shows.", "invalid_request");
  const mine = hit(`link-code:${viewer.account.id}`, PER_ACCOUNT, WINDOW_MS);
  if (!mine.ok) return tooMany(mine.retryAfterS);
  const key = LoginGuard.clientKey(request.headers);
  const address = key === LoginGuard.DIRECT ? hit("link-code:shared", SHARED, WINDOW_MS) : hit(`link-code:at:${key}`, PER_ADDRESS, WINDOW_MS);
  if (!address.ok) return tooMany(address.retryAfterS);
  const found = deviceForUserCode(parsed.data.code);
  if (!found) return linkError(404, "That code didn't match. Check it in the app and type it once more.", "no-match");
  return Response.json(
    {
      ok: true,
      device: found.id,
      appName: cleanAppName(found.appName),
      askedAgoS: Math.max(0, Math.round((Date.now() - found.createdAt) / 1000)),
      ...(found.country && { country: found.country }),
      token: allowToken(session, `device:${found.id}`),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
