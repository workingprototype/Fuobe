import { connection } from "next/server";
import { fileRecord } from "@/server/account-library";
import { adminAccess, auditFileView } from "@/server/admin-tokens";
import { storedFileResponse } from "@/server/file-response";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * A stored file, for an admin token with outputs:view (or the owner): the path as in an output's url after /api/files/.
 * Accounts' files, held ones too (waiting for their check, or hidden: what moderation has to see), and the owner's own
 * (the admin list's Ours: its runs' inputs and results). Unknown paths are a 404. Every view by a token is logged, with
 * the account (or "owner"). Byte ranges work.
 *
 * A file sent is kept by the browser that asked, as /api/files keeps a person's own: "private" (never in a shared cache),
 * for a year, since a stored path names one file for good. So a picture or clip opened once opens again at once. Every
 * other answer (a refusal, a miss) is "no-store". The check above runs on every request: nothing answers "not changed".
 */
export async function GET(request: Request, ctx: RouteContext<"/api/admin/files/[...path]">) {
  await connection();
  const access = adminAccess(request, "outputs:view", "You can't open this.");
  if (access instanceof Response) return access;
  const { path: parts } = await ctx.params;
  // Next has decoded each segment once already: decoding again would turn %252e into "." (stored names never need it).
  const rel = parts.join("/");
  const file = fileRecord(rel);
  if (!file) return Response.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  auditFileView(access.actor, rel, file.account ?? "owner", file.held);
  const res = await storedFileResponse(request, rel);
  if (res.status !== 200 && res.status !== 206) res.headers.set("Cache-Control", "no-store");
  return res;
}
