import { connection } from "next/server";
import { accountSpaceGb } from "@/server/account-files";
import { adminAccess, audit } from "@/server/admin-tokens";
import { setSetting } from "@/server/settings";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * What every account may keep (owner only, or an admin token with site:read): `spaceGb`, the space for each account's
 * files in GB. The same number as Settings → Accounts → Space for each account.
 */
export async function GET(request: Request) {
  await connection();
  const access = adminAccess(request, "site:read", "Only the studio's owner sees the site's switches");
  if (access instanceof Response) return access;
  return Response.json({ spaceGb: accountSpaceGb() }, { headers: NO_STORE });
}

/**
 * Change it (owner only, or an admin token with site:write): `{ spaceGb: 20 }`, a whole number of GB from 1. Each change
 * is written to the admin log with the value before and after. It applies at once to every account, with no restart.
 */
export async function PATCH(request: Request) {
  const access = adminAccess(request, "site:write", "Only the studio's owner changes the site's switches");
  if (access instanceof Response) return access;
  const body = (await request.json().catch(() => null)) as { spaceGb?: unknown } | null;
  const value = body && typeof body === "object" ? body.spaceGb : undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 999_999 || Object.keys(body ?? {}).length !== 1) {
    audit(access.actor, "site.accounts", null, { keys: body && typeof body === "object" ? Object.keys(body).slice(0, 8) : [] }, 400);
    return Response.json({ error: `Send { "spaceGb": 10 }: a whole number of GB, 1 or more` }, { status: 400, headers: NO_STORE });
  }
  const before = accountSpaceGb();
  setSetting("accountSpaceGb", String(value), { audited: true });
  const after = accountSpaceGb();
  audit(access.actor, "site.accounts", null, { before, after }, 200);
  return Response.json({ spaceGb: after }, { headers: NO_STORE });
}
