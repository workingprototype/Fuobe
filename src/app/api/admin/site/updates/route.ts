import { connection } from "next/server";
import { adminAccess, audit } from "@/server/admin-tokens";
import { setSetting } from "@/server/settings";
import { updateSettings } from "@/server/update-offers";

const NO_STORE = { "Cache-Control": "no-store" };
const KEYS = ["tell", "share"];

/**
 * The update settings (owner only, or an admin token with site:read): `tell`, whether a Fuobe that asks this one is
 * told about the newest version, and `share`, the share of them that are, 0 to 100. The same as Settings → Updates.
 */
export async function GET(request: Request) {
  await connection();
  const access = adminAccess(request, "site:read", "Only the studio's owner sees the site's switches");
  if (access instanceof Response) return access;
  return Response.json(updateSettings(), { headers: NO_STORE });
}

/**
 * Change them (owner only, or an admin token with site:write): `{ tell: false }`, `{ share: 10 }` or both. Each change
 * is written to the admin log with the values before and after, and applies to the next Fuobe that asks.
 */
export async function PATCH(request: Request) {
  const access = adminAccess(request, "site:write", "Only the studio's owner changes the site's switches");
  if (access instanceof Response) return access;
  const body = (await request.json().catch(() => null)) as { tell?: unknown; share?: unknown } | null;
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
  const fine =
    keys.length > 0 &&
    keys.every((k) => KEYS.includes(k)) &&
    (body!.tell === undefined || typeof body!.tell === "boolean") &&
    (body!.share === undefined || (typeof body!.share === "number" && Number.isInteger(body!.share) && body!.share >= 0 && body!.share <= 100));
  if (!fine) {
    audit(access.actor, "site.updates", null, { keys: keys.slice(0, 8) }, 400);
    return Response.json({ error: `Send { "tell": true } or { "share": 100 }: tell is true or false, share is a whole number from 0 to 100` }, { status: 400, headers: NO_STORE });
  }
  const before = updateSettings();
  if (body!.tell !== undefined) setSetting("updatesTell", body!.tell ? "on" : "off", { audited: true });
  if (body!.share !== undefined) setSetting("updatesShare", String(body!.share), { audited: true });
  const after = updateSettings();
  audit(access.actor, "site.updates", null, { before, after }, 200);
  return Response.json(after, { headers: NO_STORE });
}
