import { connection } from "next/server";
import { adminApp, listGrants } from "@/server/account-apps";
import { adminAccess, auditRead } from "@/server/admin-tokens";
import { accountAppsOn, accountInfo } from "@/server/auth";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * An account's linked apps, the removed ones too (an admin token with accounts:read, or the owner): each with its name,
 * address, version, install id, scopes and when it was added, last used and removed. Never a token. 404 while linked
 * apps are off.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/admin/accounts/[id]/apps">) {
  await connection();
  const access = adminAccess(request, "accounts:read", "You can't open this.");
  if (access instanceof Response) return access;
  if (!accountAppsOn(request.headers.get("host"))) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  const { id } = await ctx.params;
  if (!accountInfo(id)) return Response.json({ error: "No such account" }, { status: 404, headers: NO_STORE });
  auditRead(access.actor, "account.read", null, id);
  return Response.json({ items: listGrants(id, { all: true }).map(adminApp) }, { headers: NO_STORE });
}
