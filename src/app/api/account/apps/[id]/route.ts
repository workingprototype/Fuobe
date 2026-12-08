import { revokeGrant } from "@/server/account-apps";
import { accountAppsOn, hasAppBearer, requestAccount } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * Remove one of an account's linked apps: it is deleted with its tokens, at once. The account's own signed-in browser only (an app's
 * token can't remove an app). 404 for an app that isn't this account's, for anyone else, and while linked apps are off.
 */
const NO_STORE = { "Cache-Control": "no-store" };
const notHere = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
const PER_MINUTE = 30;

export async function DELETE(request: Request, ctx: RouteContext<"/api/account/apps/[id]">): Promise<Response> {
  if (!accountAppsOn(request.headers.get("host")) || hasAppBearer(request)) return notHere();
  const account = requestAccount(request);
  if (!account) return notHere();
  const rate = hit(`apps-remove:${account.id}`, PER_MINUTE, 60_000);
  if (!rate.ok) return Response.json({ error: "Too many requests. Try again in a minute." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfterS) } });
  const { id } = await ctx.params;
  if (!/^[0-9a-f]{18}$/.test(id) || !revokeGrant(account.id, id)) return notHere();
  return new Response(null, { status: 204, headers: NO_STORE });
}
