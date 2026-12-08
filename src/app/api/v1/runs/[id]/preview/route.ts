import { connection } from "next/server";
import { GET as rowPreview } from "@/app/api/generations/[id]/preview/route";
import { RUN_ID } from "@/lib/link-v1";
import { linkRunById } from "@/server/link-runs";
import { runRows, siteRequest, v1Caller, v1Error, v1Safe } from "@/server/link-v1";

/**
 * A run's latest preview picture while it works (a JPEG): the address a run's `preview` gives, which names the row of
 * the run (`?n=`) and changes with every new picture. 404 `not-found` when there is none: before the run works, once it
 * has ended, and for a run that shows no preview.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/runs/[id]/preview">): Promise<Response> {
  await connection();
  const { id } = await ctx.params;
  return v1Safe(async () => {
    const viewer = v1Caller(request, "preview");
    if (viewer instanceof Response) return viewer;
    const link = RUN_ID.test(id) ? linkRunById(viewer.account.id, id) : null;
    const n = new URL(request.url).searchParams.get("n") ?? "0";
    const row = link && /^\d{1,2}$/.test(n) ? runRows(link)[Number(n)] : undefined;
    if (!row) return v1Error("not-found");
    const res = await rowPreview(siteRequest(viewer, request, `/api/generations/${row.id}/preview`, { method: "GET" }), { params: Promise.resolve({ id: row.id }) });
    return res.status === 200 ? res : v1Error("not-found");
  });
}
