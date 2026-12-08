import { adminApp, revokeGrant } from "@/server/account-apps";
import { adminAccess, audit } from "@/server/admin-tokens";
import { accountAppsOn, accountInfo } from "@/server/auth";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Remove one of an account's linked apps (an admin token with accounts:write, or the owner): its tokens stop at once.
 * Answers the app as it is now. 404 for an unknown account or an app that isn't linked to it (or was removed already),
 * and while linked apps are off.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/admin/accounts/[id]/apps/[grant]/revoke">) {
  const access = adminAccess(request, "accounts:write", "You can't open this.");
  if (access instanceof Response) return access;
  if (!accountAppsOn(request.headers.get("host"))) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  const { id, grant } = await ctx.params;
  if (!accountInfo(id)) return Response.json({ error: "No such account" }, { status: 404, headers: NO_STORE });
  const removed = /^[0-9a-f]{18}$/.test(grant) ? revokeGrant(id, grant) : null;
  if (!removed) {
    audit(access.actor, "account.app.revoke", id, null, 404);
    return Response.json({ error: "No such linked app" }, { status: 404, headers: NO_STORE });
  }
  audit(access.actor, "account.app.revoke", id, { app: removed.id }, 200);
  return Response.json(adminApp(removed), { headers: NO_STORE });
}
