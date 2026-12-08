import { connection } from "next/server";
import { ALLOW_PATH, CODE_PATH, LINKED_LIBRARY, linkRequestQuery, readLinkRequest } from "@/lib/account-apps";
import { allowToken, linkError, linkOff, returnCookieFrom, returnCookieValue, returnSetCookie, tooMany, visitorLimit } from "@/server/account-app-requests";
import { accountAppsOn, requestViewer, sessionCookieOf } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * What the link pages (/link/allow, /link/code) show, for whoever opened them. `?page=code` asks for the code page;
 * anything else is read as a request to link an app (/link/allow's own query).
 *
 * - A request that can't be taken: `{ ok: false, problem }`, for anyone (nobody signs in to read that).
 * - A guest: 401 `{ signIn: true, next }`, and the page to come back to is kept in a cookie, so it holds through
 *   sign-up, a provider's sign-in and any step between.
 * - The studio's owner: `{ ok: false, problem: "owner" }` (an app is linked to an account).
 * - An account: `{ ok: true, … }` with the token its Allow press sends back. The Allow page never answers by itself,
 *   whatever was allowed before.
 *
 * 404 while linked apps are off. 120 loads a minute per visitor, and 60 per account.
 */

const NO_STORE = { "Cache-Control": "no-store" };
const PER_MINUTE = 60;
/** Loads of the pages a visitor may make a minute, signed in or not. */
const PER_VISITOR = 120;

export async function GET(request: Request): Promise<Response> {
  await connection();
  if (!accountAppsOn(request.headers.get("host"))) return linkOff();
  const limited = visitorLimit(request, "link-check", PER_VISITOR, 60_000);
  if (limited) return limited;
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  const codePage = url.searchParams.get("page") === "code";
  const asked = codePage ? null : readLinkRequest((k) => url.searchParams.get(k));
  if (asked && !asked.ok) return Response.json({ ok: false, problem: asked.why }, { headers: NO_STORE });
  const next = asked?.ok ? `${ALLOW_PATH}?${linkRequestQuery(asked.request)}` : CODE_PATH;

  const viewer = requestViewer(request);
  if (viewer.kind === "guest") {
    const value = returnCookieValue(next);
    return Response.json({ signIn: true, next }, { status: 401, headers: { ...NO_STORE, ...(value && { "Set-Cookie": returnSetCookie(value, secure) }) } });
  }
  // Signed in and on the page: the way back is no longer needed.
  const headers: Record<string, string> = { ...NO_STORE, ...(returnCookieFrom(request.headers.get("cookie")) && { "Set-Cookie": returnSetCookie(null, secure) }) };
  if (viewer.kind === "owner") return Response.json({ ok: false, problem: "owner" }, { headers });
  const rate = hit(`link-check:${viewer.account.id}`, PER_MINUTE, 60_000);
  if (!rate.ok) return tooMany(rate.retryAfterS);
  const session = sessionCookieOf(request);
  if (!session) return linkError(401, "Sign in to keep going.", "sign-in");
  if (!asked?.ok) return Response.json({ ok: true, kind: "code", email: viewer.account.email }, { headers });
  const { request: r } = asked;
  return Response.json(
    {
      ok: true,
      kind: "app",
      email: viewer.account.email,
      address: r.address,
      appName: r.appName,
      token: allowToken(session, linkRequestQuery(r)),
      library: LINKED_LIBRARY,
    },
    { headers },
  );
}
