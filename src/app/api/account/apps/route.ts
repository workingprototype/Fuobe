import { connection } from "next/server";
import { connectedApp, listGrants } from "@/server/account-apps";
import { accountAppsOn, hasAppBearer, requestAccount } from "@/server/auth";
import { hit } from "@/server/rate";

/**
 * The apps an account linked (Settings → Account → Connected apps): each with its name, address, version, when it was
 * added and last used. Never a token. The account's own signed-in browser only: an app's token can't read it. 404 for
 * anyone else, and while linked apps are off.
 */
const NO_STORE = { "Cache-Control": "no-store" };
const notHere = () => Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
const PER_MINUTE = 120;

export async function GET(request: Request): Promise<Response> {
  await connection();
  if (!accountAppsOn(request.headers.get("host")) || hasAppBearer(request)) return notHere();
  const account = requestAccount(request);
  if (!account) return notHere();
  const rate = hit(`apps:${account.id}`, PER_MINUTE, 60_000);
  if (!rate.ok) return Response.json({ error: "Too many requests. Try again in a minute." }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfterS) } });
  return Response.json({ items: listGrants(account.id).map(connectedApp) }, { headers: NO_STORE });
}
