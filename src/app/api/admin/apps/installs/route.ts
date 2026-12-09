import { connection } from "next/server";
import { adminAccess, auditRead } from "@/server/admin-tokens";
import { listInstalls } from "@/server/update-offers";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The Fuobes that asked this one for the newest version (owner only, or an admin token with site:read): how many, by
 * the version they run and by day, and the rows, most recently asked first. A row is an install id, its version,
 * whether its files were changed, and when it first and last asked. `limit` 1 to 500 (100 when not given); `before` is
 * the last page's `next`.
 */
export async function GET(request: Request) {
  await connection();
  const access = adminAccess(request, "site:read", "Only the studio's owner sees the installs that asked");
  if (access instanceof Response) return access;
  const q = new URL(request.url).searchParams;
  const asked = q.get("limit");
  const limit = asked === null ? 100 : Math.trunc(Number(asked));
  if (!Number.isFinite(limit) || limit < 1 || limit > 500) return Response.json({ error: "limit is 1 to 500" }, { status: 400, headers: NO_STORE });
  const before = q.get("before");
  if (before !== null && !/^\d{1,16}\.[A-Za-z0-9._+:-]{1,64}$/.test(before)) return Response.json({ error: "before is the last page's next" }, { status: 400, headers: NO_STORE });
  auditRead(access.actor, "apps.installs");
  return Response.json(listInstalls({ limit, before }), { headers: NO_STORE });
}
